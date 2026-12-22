"use strict";
const { INSPECTION_BUDGETS, MAX_DECODED_SOURCE_BYTES, decodedSourceBytes } = require("./limits.js");
const { ISSUE } = require("./outcomes.js");
const { issueMessage } = require("./messages.js");
const { basename } = require("./paths.js");
const { SUPPORTED_FORMATS, supportedFormatList } = require("./formats.js");
const { hdrPngValues } = require("./png-count.js");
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
    if (descriptor.hdrPng !== undefined && !hdrPngValues(descriptor.hdrPng)) {
        return [issueMessage("unsupported-content", "inspection", "hdrPngEncodingUnsupported")];
    }
    if (decodedSourceBytes(descriptor) > MAX_DECODED_SOURCE_BYTES) { return [sourceIssue("source-budget")]; }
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
    return Boolean(admission?.image?.format) && admission.identity === captured.identity && admission.version === captured.version &&
        Object.entries(admission.image).every(([field, value]) => captured[field] === value);
}

function captureIssue(path, diagnostic) {
    return { source: path, ...issueMessage(ISSUE.operation, "capture", "sourceCaptureFailed"), diagnostic };
}

function changedSourceIssue(path, diagnostic = null) {
    return { ...sourceIssue("changed", {}, diagnostic), source: path, stage: "capture" };
}
module.exports = { SOURCE_REFUSAL_CODES, sourceIssue, sourceFileIssue, sourceIssues, orientedSize, sourceRefusal, matchesAdmission, captureIssue, changedSourceIssue };
