"use strict";
const { rgbOf } = require("../core/color.js");
const { message } = require("../core/messages.js");
const { pngCicpKind, pngCicpValues } = require("../core/png-count.js");
const { sourceIssue, sourceLayout, sourceColor } = require("../core/source-policy.js");
const { imageInspection } = require("./image-inspection.js");
const { buildFieldsArgv } = require("./headers.js");
const { buildThumbnailArgv, buildFlattenArgv, buildDecodeArgv, SOURCE_VIPS_ENV, renderingBudget } = require("./commands.js");

const { OperationError, diagnosticText, commandOf } = require("../core/errors.js");
const { CICP_FIELDS, decodingDamage, fieldAbsent, scalarValues, missingDecoder } = require("./metadata.js");

const VIPS_ENV = { VIPS_CONCURRENCY: "2", VIPS_DISC_THRESHOLD: "32m", VIPS_BLOCK_UNTRUSTED: undefined };

function runVips(operations, argv, label, { sourceInput, ...options } = {}) {
    return operations.run(argv, label, { ...options, env: sourceInput ? { ...VIPS_ENV, ...SOURCE_VIPS_ENV } : VIPS_ENV });
}

async function decode(operations, argv, label, options) {
    try { return await runVips(operations, argv, label, options); }
    catch (error) {
        if (!(error instanceof OperationError)) { throw error; }
        const detail = diagnosticText(error);
        const codec = missingDecoder(detail);
        if (codec) {
            const diagnostic = { ...error.diagnostic, message: detail };
            const issue = sourceIssue("decoder-missing", { codec, platform: operations.platform }, diagnostic);
            throw new OperationError(issue.message, { cause: error, diagnostic, issues: [{ ...issue, stage: "preparation" }] });
        }
        if (decodingDamage(detail)) {
            throw new OperationError(message("sourceDamaged"), { cause: error, evidence: "damaged-source",
                diagnostic: { ...error.diagnostic, message: detail }, command: commandOf(error) });
        }
        throw error;
    }
}

const LOSSLESS_DEPTH = 16;
const SDR_DEPTH = 8;

function neutralMatte(background) {
    const { red, green, blue } = rgbOf(background);
    return red === green && green === blue;
}

async function confirmPngColor(operations, header, raster, { expected, timeoutMs, unavailable }) {
    const label = message("operationNormalizingImage");
    const argv = buildFieldsArgv(header, CICP_FIELDS, [raster]);
    const response = await runVips(operations, argv, label, { timeoutMs }).catch((error) => {
        if (!(error instanceof OperationError) || !CICP_FIELDS.some((field) => fieldAbsent(diagnosticText(error), field))) { throw error; }
        throw new OperationError(message(unavailable), { cause: error });
    });
    const values = scalarValues(response, expected.length);
    if (!expected.every((value, index) => String(value) === values[index])) {
        throw new OperationError(message(unavailable));
    }
}

async function normalizePngColor(source, { grayscale, alpha, color, depth, transform, confirmColor }) {
    if (color === "cicp") {
        // CICP2scRGB's 16-bit path expects RGB16. Preserve gray samples and alpha during promotion.
        if (source.interpretation === "grey16") { await transform("colourspace", ["rgb16"], { name: "rgb16" }); }
        await confirmColor();
        await transform("CICP2scRGB", []);
        await transform("scRGB2CICP", ["--colour-primaries=bt709", "--transfer-characteristics=srgb", `--depth=${depth}`]);
        if (grayscale) { await transform("colourspace", [depth === LOSSLESS_DEPTH ? "grey16" : "b-w"]); }
    } else if (color === "icc") {
        await transform("icc_transform", ["srgb", "--embedded", `--depth=${depth}`]);
        if (grayscale) { await transform("colourspace", ["grey16"]); }
    } else if (alpha && source.interpretation === "grey16" && !grayscale) {
        await transform("colourspace", ["rgb16"]);
    }
}

async function normalizePng(operations, tools, { captured, source, page, settings, remove, grayscale, layout, color }) {
    const { vips, vipsheader } = tools;
    const { toolPath } = operations;
    const timeoutMs = renderingBudget(source);
    const { highPrecision, alpha } = layout;
    const depth = highPrecision ? LOSSLESS_DEPTH : SDR_DEPTH;
    const intermediates = [];
    const raster = { input: `${toolPath(captured.path)}[fail-on=warning]` };
    async function transform(operation, args, { sourceInput, name = operation } = {}) {
        const path = `${page.path}-${name}.v`;
        intermediates.push(path);
        await decode(operations, [vips, operation, raster.input, toolPath(path), ...args], message("operationNormalizingImage"), { sourceInput, timeoutMs });
        Object.assign(raster, { input: toolPath(path) });
    }
    try {
        await transform("autorot", [], { sourceInput: true });
        await normalizePngColor(source, { grayscale, alpha, color, depth, transform,
            confirmColor: () => confirmPngColor(operations, vipsheader, raster.input, { expected: pngCicpValues(source.pngCicp),
                timeoutMs, unavailable: pngCicpKind(source.pngCicp) === "hdr" ? "hdrPngDecoderUnavailable" : "pngCicpDecoderUnavailable" }) });
        if (alpha) {
            const path = `${page.path}-flatten.v`;
            intermediates.push(path);
            await runVips(operations, buildFlattenArgv(vips, raster.input, toolPath(path),
                { background: settings.background, highPrecision, grayscale, intermediate: true }),
                message("operationFlattening"), { timeoutMs });
            Object.assign(raster, { input: toolPath(path) });
        }
        const { widthPixels, heightPixels } = page.placement;
        const output = `${toolPath(page.path)}[keep=none,bitdepth=${depth}]`;
        const command = widthPixels !== source.width || heightPixels !== source.height
            ? [vips, "resize", raster.input, output, String(widthPixels / source.width), `--vscale=${heightPixels / source.height}`]
            : [vips, "copy", raster.input, output];
        await runVips(operations, command, message("operationNormalizingImage"), { timeoutMs });
        operations.verifyFile(page.path, message("artifactPreparedImage"));
    } finally { for (const path of intermediates) { remove(path); } }
}

async function normalizeThumbnail(operations, tools, { captured, source, page, settings, remove }, { alpha, grayscale }) {
    const { path, placement, encoding } = page;
    const prepared = `${path}.v`;
    const { toolPath } = operations;
    const timeoutMs = renderingBudget(source);
    const restoreGray = grayscale && source.icc;
    const matteInput = restoreGray ? `${path}-gray.v` : prepared;
    try {
        await decode(operations, buildThumbnailArgv(tools.vips, toolPath(captured.path), toolPath(alpha ? prepared : path),
            { placement, encoding, intermediate: alpha, convertToSrgb: source.bands !== 1 && !grayscale || source.icc,
                background: settings.background, quality: settings.quality }), message("operationNormalizingImage"),
        { sourceInput: true, timeoutMs });
        if (restoreGray) {
            await runVips(operations, [tools.vips, "colourspace", toolPath(prepared), toolPath(matteInput), "b-w"],
                message("operationNormalizingImage"), { timeoutMs });
        }
        if (alpha) {
            await runVips(operations, buildFlattenArgv(tools.vips, toolPath(matteInput), toolPath(path), { ...settings, grayscale }),
                message("operationFlattening"), { timeoutMs });
        }
        operations.verifyFile(path, message("artifactPreparedImage"));
    } finally {
        if (alpha) { remove(prepared); }
        if (restoreGray) { remove(matteInput); }
    }
}

async function normalizeImage(operations, tools, input) {
    const { source, page, settings } = input;
    const layout = sourceLayout(source);
    if (!layout) { throw new TypeError("Image preparation requires qualified source layout facts."); }
    const png = page.encoding === "png";
    const alpha = png && layout.alpha;
    const color = sourceColor(source);
    const cicp = color === "cicp";
    const grayscale = layout.gray && (alpha ? neutralMatte(settings.background) : cicp);
    if (color === "unsupported-hdr") { throw new OperationError(message("hdrPngEncodingUnsupported")); }
    const explicitSrgb = color === "icc" || (color === "srgb" && !layout.gray);
    if (png && (layout.highPrecision || cicp)) {
        await normalizePng(operations, tools, { ...input, layout, color, grayscale });
        return !grayscale && (cicp || explicitSrgb) ? { colorSpace: "srgb" } : {};
    }
    await normalizeThumbnail(operations, tools, input, { alpha, grayscale });
    return !grayscale && source.format === "PNG" && explicitSrgb ? { colorSpace: "srgb" } : {};
}

function conversionOperations(operations, tools) {
    const { toolPath } = operations;
    return {
        ...imageInspection(operations, tools),
        checkDecode: (path, source) => decode(operations, buildDecodeArgv(tools.vips, toolPath(path)), message("operationCheckingImageData"),
            { sourceInput: true, timeoutMs: renderingBudget(source) }),
        prepareImage: (input) => normalizeImage(operations, tools, input)
    };
}
module.exports = { conversionOperations };
