"use strict";
const { INSPECTION_BUDGETS, MAX_DECODED_SOURCE_BYTES, decodedSourceBytes } = require("./limits.js");
const { ISSUE } = require("./outcomes.js");
const { issueMessage } = require("./messages.js");
const { basename } = require("./paths.js");
const { SUPPORTED_FORMATS, supportedFormatList } = require("./formats.js");
const { pngCicpKind } = require("./png-count.js");
const { installGuide } = require("./installation-guide.js");
const FIRST_TURNED = 5;
const LAST_ORIENTATION = 8;

const SOURCE_MESSAGES = Object.freeze({
    unreadable: "sourcePermissionDenied",
    "in-use": "fileInUse",
    empty: "sourceEmpty",
    unexaminable: "sourceUnexaminable",
    "native-timeout": "sourceInspectionTimedOut",
    "not-an-image": "sourceUnsupportedContent",
    "unsupported-content": "sourceUnsupportedContent",
    "multiple-images": "sourceImageSequence",
    damaged: "sourceDamaged",
    "decoder-missing": "sourceDecoderMissing",
    "unsupported-jpeg-coding": "sourceUnsupportedJpegCoding",
    changed: "sourceChanged",
    missing: "sourceMissingAfterSelection",
    unknown: "sourceInspectionUnknown",
    "jpeg-header-budget": "sourceJpegHeaderBudget",
    "jpeg-scan-budget": "sourceJpegScanBudget",
    "jpeg-fill-budget": "sourceJpegFillBudget",
    "webp-chunk-budget": "sourceWebpChunkBudget",
    "heif-box-budget": "sourceHeifBoxBudget",
    "png-chunk-budget": "sourcePngChunkBudget",
    "source-budget": "sourceDecodeBudget"
});

const SOURCE_REFUSAL_CODES = Object.freeze(Object.keys(SOURCE_MESSAGES));

function sourceIssue(code, facts = {}, diagnostic = null) {
    let wording = SOURCE_MESSAGES[code];
    if (code === "unreadable" && facts.unavailable) { wording = "sourceUnavailable"; }
    if (code === "multiple-images" && Number.isSafeInteger(facts.pages) && facts.pages > 1) { wording = "sourceMultipleImages"; }
    if (!Object.hasOwn(SOURCE_MESSAGES, code)) { throw new Error("Unknown source issue code."); }
    const params = { ...code === "multiple-images" ? { pages: facts.pages } : {},
        ...wording === "sourceUnsupportedContent" ? { formats: supportedFormatList() } : {},
        ...code === "decoder-missing" ? { codec: facts.codec, guide: installGuide(facts.platform) } : {},
        ...Object.hasOwn(INSPECTION_BUDGETS, code) ? { limit: INSPECTION_BUDGETS[code] } : {} };
    return { ...issueMessage(code, "inspection", wording, params), ...(diagnostic ? { diagnostic } : {}) };
}

function sourceFileIssue(facts) {
    if (facts.readable !== true) { return sourceIssue("unreadable"); }
    if (typeof facts.size !== "string" || !/^\d+$/u.test(facts.size)) { return sourceIssue("unreadable", { unavailable: true }); }
    return Number(facts.size) === 0 ? sourceIssue("empty") : null;
}

// These are decoder layouts, not claims about the source's color encoding.
const GRAY_BANDS = 1;
const RGB_BANDS = 3;
const CMYK_BANDS = 4;
const PHOTO_FORMATS = ["JPEG", "PNG", "TIFF", "WebP", "HEIF"];
const LOSSLESS_FORMATS = ["PNG", "TIFF", "HEIF"];
const LAYOUTS = {
    "b-w": { formats: PHOTO_FORMATS, sample: "uchar", channels: GRAY_BANDS, alpha: true },
    grey16: { formats: LOSSLESS_FORMATS, sample: "ushort", channels: GRAY_BANDS, alpha: true },
    srgb: { formats: PHOTO_FORMATS, sample: "uchar", channels: RGB_BANDS, alpha: true },
    rgb16: { formats: LOSSLESS_FORMATS, sample: "ushort", channels: RGB_BANDS, alpha: true },
    cmyk: { formats: ["JPEG", "TIFF"], sample: "uchar", channels: CMYK_BANDS, alpha: false },
    scrgb: { formats: ["TIFF"], sample: "float", channels: RGB_BANDS, alpha: false },
    lab: { formats: ["TIFF"], sample: "float", channels: RGB_BANDS, alpha: false }
};

function sourceLayout({ format, interpretation, sampleFormat, bands }) {
    const layout = Object.hasOwn(LAYOUTS, interpretation) ? LAYOUTS[interpretation] : null;
    if (!layout?.formats.includes(format) || sampleFormat !== layout.sample) { return null; }
    const alpha = layout.alpha && format !== "JPEG" && bands === layout.channels + 1;
    if (bands !== layout.channels && !alpha) { return null; }
    return { alpha, gray: layout.channels === GRAY_BANDS, highPrecision: layout.sample === "ushort" };
}

function equalFacts(left, right) {
    if (left === right) { return true; }
    if (!left || !right || typeof left !== "object" || typeof right !== "object") { return false; }
    if (Array.isArray(left) !== Array.isArray(right)) { return false; }
    const keys = Object.getOwnPropertyNames(left);
    return keys.length === Object.getOwnPropertyNames(right).length &&
        keys.every((field) => Object.hasOwn(right, field) && equalFacts(left[field], right[field]));
}

const PQ_TRANSFER = 16;
const HLG_TRANSFER = 18;
const HDR_TRANSFER_CODES = new Set([PQ_TRANSFER, HLG_TRANSFER]);

function heifColorIssue(descriptor) {
    const signals = descriptor.heifColor?.signals;
    const decoder = descriptor.heifDecoder ?? {};
    // Only nclx properties supply a transfer characteristic.
    if (signals?.some(({ transfer }) => HDR_TRANSFER_CODES.has(transfer)) ||
        HDR_TRANSFER_CODES.has(Number(decoder["cicp-transfer-characteristics"]))) {
        return issueMessage("unsupported-content", "inspection", "unsupportedHeifHdr");
    }
    if (signals?.some((signal) => !equalFacts(signal, signals[0]))) {
        return issueMessage("unsupported-content", "inspection", "conflictingHeifColor");
    }
    return null;
}

/** Pick one color interpretation; observed source signals stay separate. */
function sourceColor(source) {
    if (source.format === "HEIF") { return "native"; }
    const cicp = pngCicpKind(source.pngCicp);
    if (cicp === "hdr" || cicp === "sdr") { return "cicp"; }
    if (cicp !== "absent") { return cicp; }
    if (source.icc) { return "icc"; }
    if (source.pngSrgb) { return "srgb"; }
    return "unspecified";
}

function sourceIssues(descriptor) {
    if (descriptor.problem) { return [sourceIssue(descriptor.problem, descriptor, descriptor.diagnostic)]; }
    if (!SUPPORTED_FORMATS.some(({ family }) => family === descriptor.format)) {
        return [sourceIssue("not-an-image")];
    }
    if (![descriptor.width, descriptor.height, descriptor.bands, descriptor.pages, descriptor.orientation]
        .every((value) => Number.isSafeInteger(value) && value > 0) || descriptor.orientation > LAST_ORIENTATION) {
        return [sourceIssue("damaged")];
    }
    if (descriptor.pages !== 1) { return [sourceIssue("multiple-images", descriptor)]; }
    if (descriptor.format === "HEIF") {
        const issue = heifColorIssue(descriptor);
        if (issue) { return [issue]; }
    }
    const color = sourceColor(descriptor);
    if (color === "unsupported-hdr") {
        return [issueMessage("unsupported-content", "inspection", "hdrPngEncodingUnsupported")];
    }
    if (!descriptor.sampleFormat || !descriptor.interpretation ||
        descriptor.pngIcc && !descriptor.icc && color !== "cicp") { return [sourceIssue("unexaminable")]; }
    const layout = sourceLayout(descriptor);
    if (!layout || (descriptor.format === "TIFF" && layout.alpha && !descriptor.tiffAlpha)) {
        return [issueMessage("unsupported-content", "inspection", "sourceUnsupportedLayout")];
    }
    if (color === "unknown") { return [issueMessage("unsupported-content", "inspection", "sourceUnsupportedPngColor")]; }
    if (decodedSourceBytes(descriptor, color === "cicp") > MAX_DECODED_SOURCE_BYTES) {
        return [sourceIssue("source-budget")];
    }
    return [];
}

function orientedSize(width, height, orientation) {
    return orientation >= FIRST_TURNED && orientation <= LAST_ORIENTATION
        ? { width: height, height: width } : { width, height };
}

function sourceRefusal(path, issue) {
    return { path, name: basename(path), reason: issue.message, code: issue.code, stage: issue.stage,
        ...(issue.messageId === undefined ? {} : { messageId: issue.messageId, messageParams: issue.params }),
        ...(issue.diagnostic ? { diagnostic: issue.diagnostic } : {}) };
}

/** Both native identity/version and every inspected image fact must remain the same. */
function matchesAdmission(admission, captured) {
    const { identity, version, ...image } = captured;
    delete image.path;
    return Boolean(admission?.image?.format) && admission.identity === identity && admission.version === version &&
        equalFacts(admission.image, image);
}

function captureIssue(path, diagnostic) {
    return { source: path, ...issueMessage(ISSUE.operation, "capture", "sourceCaptureFailed"), diagnostic };
}

function changedSourceIssue(path, diagnostic = null) {
    return { ...sourceIssue("changed", {}, diagnostic), source: path, stage: "capture" };
}
module.exports = { SOURCE_REFUSAL_CODES, sourceIssue, sourceFileIssue, sourceIssues, sourceLayout, sourceColor,
    orientedSize, sourceRefusal, matchesAdmission, captureIssue, changedSourceIssue };
