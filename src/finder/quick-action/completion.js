"use strict";
const { ACTIONS, message } = require("../../core/messages.js");
const { APP_NAME, VERSION } = require("../../core/product.js");
const { summarizeRun } = require("../../core/run-summary.js");
const { headline, reportText } = require("../../core/run-report.js");
const { displayPath } = require("../../core/display-path.js");

// The dialog adds the version after the elapsed time; the command line has --version for that.
function completionMessage(result, includeHeadline, locale) {
    return [reportText(result, includeHeadline, displayPath, locale), `${APP_NAME} ${VERSION}`].join("\n\n");
}

function revealOutputs(paths) {
    ObjC.import("AppKit");
    $.NSWorkspace.sharedWorkspace.activateFileViewerSelectingURLs($(paths.map((path) => $.NSURL.fileURLWithPath(path))));
}

function diagnosticLines(value, label = "") {
    // Values arrive through JSON, so an absent value is null, never undefined.
    if (value === null || (typeof value === "string" && value.trim() === "")) { return []; }
    if (typeof value !== "object") { return [`${label}${displayPath(value)}`]; }
    return Object.entries(value).filter(([key]) => key !== "stack").flatMap(([key, entry]) => diagnosticLines(entry, `${label}${displayPath(key)}: `));
}

function hasDiagnostic(entry) {
    return entry.code !== "canceled" || Object.entries(entry).some(([key, value]) =>
        !["code", "stage", "stack"].includes(key) && diagnosticLines(value).length > 0);
}

function technicalDetails(result) {
    // A document's diagnostics, when it has any, are issues like its others.
    const documentIssues = result.documents.flatMap((document) => [document.issues, document.diagnostics]).filter(Boolean).flat();
    const issues = [...result.issues, ...result.rejected, ...documentIssues];
    return [...result.diagnostics, ...issues.flatMap((issue) => issue.diagnostic ? [{ code: issue.code, stage: issue.stage, ...issue.diagnostic }] : [])]
        .filter(hasDiagnostic).flatMap((entry) => diagnosticLines(entry)).join("\n");
}

function showCompletion(app, result, reveal = revealOutputs, locale = new Intl.NumberFormat().resolvedOptions().locale) {
    const { showDetails } = require("./details-dialog.js");
    const summary = summarizeRun(result);
    const diagnostics = technicalDetails(result);
    const paths = [...summary.saved.flatMap((group) => group.outputs.map((output) => output.path)), ...summary.recoveries.map((entry) => entry.location)];
    const buttons = [ACTIONS.okay, ACTIONS.showInFinder, ACTIONS.details];
    const disabledButtons = buttons.filter((button) =>
        (button === ACTIONS.showInFinder && paths.length === 0) ||
        (button === ACTIONS.details && !diagnostics));
    // Details is a detour, not an ending: reading it must not take away Show
    // in Finder, so the summary returns until it is dismissed another way.
    for (;;) {
        const response = showDetails(app, { title: APP_NAME, summary: headline(summary, locale), detail: completionMessage(result, false, locale), fallbackDetail: completionMessage(result, true, locale), buttons, disabledButtons });
        if (disabledButtons.includes(buttons[response])) { return; }
        if (buttons[response] !== ACTIONS.details) {
            if (buttons[response] === ACTIONS.showInFinder) { reveal(paths); }
            return;
        }
        showDetails(app, { title: APP_NAME, summary: message("reportTechnicalDetails"), detail: diagnostics, buttons: [ACTIONS.back] });
    }
}

module.exports = { showCompletion };
