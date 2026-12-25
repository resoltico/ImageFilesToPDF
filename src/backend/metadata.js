"use strict";
const { positiveIntegerFrom } = require("../core/numbers.js");
const { OperationError } = require("../core/errors.js");
const { message } = require("../core/messages.js");
const { sourceIssue, orientedSize } = require("../core/source-policy.js");
const LOADERS = {
    jpegload: { format: "JPEG", gainMap: false }, uhdrload: { format: "JPEG", gainMap: true }, pngload: { format: "PNG", gainMap: false },
    tiffload: { format: "TIFF", gainMap: false }, heifload: { format: "HEIF", gainMap: false }, webpload: { format: "WebP", gainMap: false }
};
const REQUIRED_FIELDS = ["width", "height", "bands", "vips-loader", "interpretation"];
const CICP_FIELDS = ["cicp-colour-primaries", "cicp-transfer-characteristics", "cicp-matrix-coefficients", "cicp-full-range-flag"];
const HEIF_FIELDS = [...CICP_FIELDS, "heif-primary"];
const BASE_OPTIONAL_FIELDS = ["orientation", "n-pages", "icc-profile-data", "format"];
const OPTIONAL_FIELDS = [...BASE_OPTIONAL_FIELDS, ...HEIF_FIELDS];
const FIELD_NAMES = new Set([...REQUIRED_FIELDS, ...OPTIONAL_FIELDS]);
const PATH_SEPARATOR = ": ";
// `.+` starts at the line start whenever the line matches, so no anchor is needed.
const HEADER = /(?<path>.+):[ \t]+\d+x\d+[ \t]/u;

function normalized(text) { return String(text).replace(/\r\n?/gu, "\n"); }

function metadataError(id, params) {
    const detail = { message: message(id, params) };
    const issue = sourceIssue("unexaminable", {}, detail);
    const error = new OperationError(issue.message, { issues: [issue], diagnostic: detail });
    return error;
}

function addField(fields, line) {
    const separator = line.indexOf(":");
    if (separator === -1) { return; }
    const field = line.slice(0, separator);
    if (!FIELD_NAMES.has(field)) { return; }
    if (Object.hasOwn(fields, field)) { throw metadataError("metadataDuplicateField", { field }); }
    // Normalization already separated CR and LF. End the value at Unicode line breaks too.
    const [value] = line.slice(separator + 1).split(/[\u2028\u2029]/u, 1);
    fields[field] = value.trim();
}

function interpretationFrom(value) {
    const text = String(value ?? "").trim();
    const match = /^\(\(VipsInterpretation\) VIPS_INTERPRETATION_(?<name>\w+)\)$/u.exec(text);
    return match ? match.groups.name.toLowerCase().replace(/_/gu, "-") : text;
}

function sampleFormat(value) {
    const text = value?.trim();
    return /^\(\(VipsBandFormat\) VIPS_FORMAT_(?<name>\w+)\)$/u.exec(text)?.groups.name.toLowerCase() ?? text;
}

function unmappedLoader(loader) {
    if (!loader) { return { problem: "not-an-image" }; }
    return { problem: "unsupported-content", diagnostic: { loader } };
}

function rawMetadata(fields) {
    const loader = (fields["vips-loader"] ?? "").replace(/_buffer$/u, "");
    const mapped = Object.hasOwn(LOADERS, loader) ? LOADERS[loader] : null;
    const orientation = fields.orientation === undefined ? 1 : positiveIntegerFrom(fields.orientation);
    return { loader, format: mapped?.format, gainMap: mapped?.gainMap ?? false,
        ...(mapped ? {} : unmappedLoader(loader)),
        width: positiveIntegerFrom(fields.width), height: positiveIntegerFrom(fields.height),
        bands: positiveIntegerFrom(fields.bands), orientation,
        pages: fields["n-pages"] === undefined ? undefined : positiveIntegerFrom(fields["n-pages"]),
        icc: Object.hasOwn(fields, "icc-profile-data"), ...(fields.format ? { sampleFormat: sampleFormat(fields.format) } : {}), interpretation: interpretationFrom(fields.interpretation) };
}

function optionalFields(raw) { return raw.format === "HEIF" ? OPTIONAL_FIELDS : BASE_OPTIONAL_FIELDS; }

function parsedFields(fields) {
    const raw = rawMetadata(fields);
    return { raw, optional: optionalFields(raw).filter((field) => Object.hasOwn(fields, field)) };
}

/*
 * Exact filename removal prevents embedded newlines in a filename becoming
 * metadata: the header line loses the name, whose remainder ("WxH ...") is no
 * field, and the filename field loses its whole value.
 */
function readMetadata(text, path) {
    const name = normalized(path);
    const header = normalized(text);
    const body = (header.startsWith(`${name}: `) ? header.slice(name.length) : header).replace(`filename: ${name}\n`, "");
    const fields = {};
    for (const line of body.split("\n")) { addField(fields, line); }
    return parsedFields(fields);
}

/** Parse each header block once, in argv order. Ambiguity triggers per-file fallback. */
function readMetadataBatch(text, paths) {
    const records = new Map(paths.map((path) => [path, {}]));
    let current = null;
    let index = 0;
    for (const line of normalized(text).split("\n")) {
        const header = HEADER.exec(line);
        if (header && records.has(header.groups.path)) {
            current = header.groups.path;
            if (paths[index] !== current) { throw metadataError("metadataAmbiguousBlocks"); }
            index += 1;
        } else if (current !== null && line.startsWith(`${current}: `)) {
            addField(records.get(current), line.slice(current.length + PATH_SEPARATOR.length));
        }
    }
    if (index !== paths.length) { throw metadataError("metadataIncompleteBlocks"); }
    return paths.map((path) => parsedFields(records.get(path)));
}

function finishMetadata(raw) {
    const dimensions = orientedSize(raw.width, raw.height, raw.orientation);
    return dimensions.width === raw.width ? raw : { ...raw, ...dimensions };
}

function optionalValue(raw, field, value) {
    if (HEIF_FIELDS.includes(field)) {
        if (value === undefined) { return raw; }
        return { ...raw, heifDecoder: { ...raw.heifDecoder, [field]: value.trim() } };
    }
    if (field === "format") { return { ...raw, sampleFormat: sampleFormat(value) }; }
    if (field === "orientation") { return { ...raw, orientation: value === undefined ? 1 : positiveIntegerFrom(value) }; }
    if (field === "n-pages") { return { ...raw, pages: value === undefined ? undefined : positiveIntegerFrom(value) }; }
    if (field === "icc-profile-data") { return { ...raw, icc: value !== undefined }; }
    throw new Error("Unknown optional image metadata field.");
}

function scalarValues(text, expected) {
    const lines = normalized(text).replace(/\n$/u, "").split("\n");
    if (lines.length !== expected || lines.some((line) => line.trim() === "")) { throw metadataError("metadataScalarResponseAmbiguous"); }
    return lines.map((line) => line.trim());
}

function fieldAbsent(text, field) {
    const name = `field "${field}" not found`;
    return normalized(text).split("\n").some((line) => line.trim() === `vips_image_get: ${name}` || line.trim() === `vipsheader: vips_image_get: ${name}`);
}

// The Windows tool includes its .exe suffix in the diagnostic prefix.
function missingDecoder(text) {
    const diagnostic = normalized(text).replace(/^vips(?:header)?(?:\.exe)?:[ \t]*/gmu, "");
    return /^(?:heif: [^\n]*?)?Support for this compression format has not been built in: (?<codec>[A-Za-z0-9][A-Za-z0-9._-]*)(?:[ \t]+\([^\n]*\))?[ \t]*$/mu.exec(diagnostic)?.groups.codec;
}

function decodingDamage(text) {
    const diagnostic = normalized(text).replace(/^vips(?:header)?(?:\.exe)?:[ \t]*/gmu, "");
    return /^(?:(?:VipsJpeg|jpegload): .*?(?:truncat|premature end|corrupt jpeg|invalid jpeg|invalid sos)|(?:VipsPng|pngload): .*?(?:end of stream\b|read error|crc error)|webp: unable to parse image)/imu.test(diagnostic) ||
        /^\(vips(?:header)?(?:\.exe)?:\d+\): VIPS-WARNING \*\*: \d{2}:\d{2}:\d{2}\.\d{3}: (?:not enough data|Premature end of JPEG file)[ \t]*$/mu.test(diagnostic) ||
        /^heif: Invalid input: No 'meta' box: Cannot read full meta box \(2\.104\)[ \t]*$/mu.test(diagnostic) ||
        /^tiff2vips: Decoding error at scanline \d+(?:, \S[^\n]*)?[ \t]*$/mu.test(diagnostic) ||
        /^magickload: Magick: (?:[^\n]+: )?Can not read TIFF directory count\.(?: `TIFFFetchDirectory' @ error\/tiff\.c\/TIFFErrors\/\d+ \(null\))?[ \t]*$/mu.test(diagnostic);
}

function headerFailureCode(text) {
    const diagnostic = normalized(text).replace(/^vipsheader(?:\.exe)?:[ \t]*/gmu, "");
    if (/^VipsForeignLoad: "[\s\S]*" is not a known file format[ \t]*\n?$/u.test(diagnostic)) { return "not-an-image"; }
    if (decodingDamage(text)) { return "damaged"; }
    return "unknown";
}
module.exports = { REQUIRED_FIELDS, OPTIONAL_FIELDS, CICP_FIELDS, readMetadata, readMetadataBatch, rawMetadata, optionalFields,
    finishMetadata, optionalValue, scalarValues, fieldAbsent, headerFailureCode, decodingDamage, missingDecoder };
