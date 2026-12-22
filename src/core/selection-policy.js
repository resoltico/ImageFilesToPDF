"use strict";
const { documentPreview } = require("./document-plan.js");
const { PDF_MODE } = require("./settings.js");
const { basename } = require("./paths.js");
const { isSupportedImage, supportedFormatList } = require("./formats.js");
const { PATH_COMPONENT_MESSAGES } = require("./path-refusal.js");

const { message } = require("./messages.js");

const SELECTION_REASONS = Object.freeze({
    folder: "selectionFolder",
    "given-order-folder": "givenOrderFolder",
    "unsupported-format": "selectionUnsupportedFormat",
    "not-a-file": "sourceUnavailable",
    "not-a-path": "selectionMissing",
    syntax: "invalidLocalPath",
    "wildcard-no-match": "wildcardNoMatch",
    "wildcard-folder": "wildcardFolder",
    "invalid-path-characters": "selectionInvalidCharacters",
    "ambiguous-path": "selectionAmbiguousPath",
    "unrepresentable-name": "selectionUnrepresentableName",
    "remote-url": "selectionRemoteUrl",
    "file-url-qualifier": "fileUrlQualifier",
    "not-a-folder": "selectionNotDirectory",
    package: "selectionPackage",
    link: "selectionLink",
    "special-file": "selectionSpecialFile",
    unreadable: "sourcePermissionDenied",
    "in-use": "fileInUse",
    unexaminable: "selectionUnexaminable",
    "folder-changed": "selectionFolderChanged",
    "folder-too-large": "selectionFolderTooLarge",
    "empty-folder": "selectionEmptyFolder",
    ...PATH_COMPONENT_MESSAGES
});

const SKIP_REASONS = Object.freeze({
    link: "selectionLink",
    package: "selectionPackage",
    "unsupported-format": "selectionUnsupportedFormat",
    "recursion-disabled": "skipRecursionDisabled"
});
const DUPLICATE_KIND = Object.freeze({ folder: "folder", image: "image" });
const SELECTION_REFUSAL_CODES = Object.freeze(Object.keys(SELECTION_REASONS));
const SKIP_CODES = Object.freeze(["hidden", ...Object.keys(SKIP_REASONS)]);

function selectionEvidence() { return { duplicates: [], skipped: [], rejected: [] }; }

function describeOmissions({ duplicates = [], skipped = [] }, renderPath, locale) {
    const hidden = skipped.filter(({ code }) => code === "hidden").length;
    return [
        ...(hidden > 0 ? [message("reportHiddenSkips", { count: hidden }, renderPath, locale)] : []),
        ...duplicates.map(({ path, admitted, kind }) => message(
            kind === DUPLICATE_KIND.folder ? "selectionRepeatedFolder" : "selectionDuplicate",
            { path, admitted }, renderPath, locale
        )),
        ...skipped.filter(({ code }) => code !== "hidden").map(({ path, code }) => message("selectionSkipped", {
            path, reason: message(SKIP_REASONS[code], { formats: supportedFormatList() })
        }, renderPath, locale))
    ].join("\n");
}

const KIND_CODES = Object.freeze({ package: "package", link: "link", other: "special-file", directory: "folder", missing: "not-a-path", unreadable: "unreadable", unexaminable: "unexaminable", "in-use": "in-use" });

/* The refusal code for a selected path, or "" when it can be converted. */
function selectionReason(kind, path, regular) {
    if (Object.hasOwn(KIND_CODES, kind)) { return KIND_CODES[kind]; }
    if (!isSupportedImage(path)) { return "unsupported-format"; }
    return regular ? "" : "not-a-file";
}

function selectionRefusal(path, code, suppliedName, component) {
    if (!Object.hasOwn(SELECTION_REASONS, code)) { throw new Error(`Unknown selection refusal code: ${code}`); }
    const name = suppliedName ?? basename(path);
    const messageId = SELECTION_REASONS[code];
    const messageParams = { formats: supportedFormatList(), name,
        ...(Object.hasOwn(PATH_COMPONENT_MESSAGES, code) || code === "wildcard-no-match" || code === "not-a-folder"
            ? { path: component ?? path } : {}) };
    return { path, name, reason: message(messageId, messageParams), code, stage: "selection", messageId, messageParams };
}
function selectionContext(selection) {
    return {
        count: selection.images.length,
        selectedFolders: selection.selectedFolders ?? 0,
        previews: Object.fromEntries(Object.values(PDF_MODE).map((mode) => [mode, documentPreview(mode, selection.images)])),
        rejected: selection.rejected, duplicates: selection.duplicates, skipped: selection.skipped
    };
}

module.exports = { selectionReason, selectionRefusal, selectionContext, SELECTION_REFUSAL_CODES, SKIP_CODES, DUPLICATE_KIND, describeOmissions, selectionEvidence };
