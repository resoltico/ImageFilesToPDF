"use strict";

const { APP_NAME } = require("../../core/product.js");
const { besideSources } = require("../../core/conversion-request.js");
const { isSeparateMode } = require("../../core/settings.js");
const { describeOmissions } = require("../../core/selection-policy.js");
const { ACTIONS, message, renderDiagnostic } = require("../../core/messages.js");
const { ISSUE } = require("../../core/outcomes.js");
const { UserCanceled, OperationError } = require("../../core/errors.js");
const { displayPath } = require("../../core/display-path.js");
const { targetLine, destinationNotes } = require("../../core/plan-diagnostics.js");
const { pageMarginSummary } = require("../../core/output-description.js");
const { showDetails } = require("./details-dialog.js");
const { appkitBridge } = require("./objc-bridge.js");

function nativeDestination(bridge, separate, draft) {
    const { ns, objc } = bridge;
    const panel = ns.NSOpenPanel.openPanel;
    panel.title = ACTIONS.saveTo;
    panel.message = message("finderChooseFolder");
    panel.canChooseFiles = false;
    panel.canChooseDirectories = true;
    panel.allowsMultipleSelection = false;
    panel.canCreateDirectories = false;
    const directory = draft?.folder ?? draft?.path;
    if (directory) { panel.directoryURL = ns.NSURL.fileURLWithPath(directory); }
    if (Number(panel.runModal) !== Number(ns.NSModalResponseOK)) { return null; }
    const path = objc.unwrap(panel.URL.path);
    if (typeof path !== "string" || path === "") { throw new OperationError(message("destinationNotLocal")); }
    return separate ? { kind: "directory", path } : { kind: "file", folder: path };
}

function nameDestination(app, draft, destination) {
    const answer = app.displayDialog(message("destinationFileRequired"), {
        withTitle: APP_NAME, defaultAnswer: draft?.filename ?? "Images.pdf", buttons: [ACTIONS.continue, ACTIONS.cancel],
        defaultButton: ACTIONS.continue, cancelButton: ACTIONS.cancel
    });
    return { ...destination, filename: answer.textReturned };
}

function chooseDestination(app, settings, draft,
    { bridge = appkitBridge(globalThis.ObjC, globalThis.$), inlineFilename = false } = {}) {
    for (;;) {
        const buttons = [ACTIONS.besideSources, ...(bridge ? [ACTIONS.saveTo] : []), ACTIONS.cancel];
        const separate = isSeparateMode(settings);
        const response = app.displayDialog(message(separate ? "finderChooseSeparateDestination" : "finderChooseCombinedDestination"), {
            withTitle: APP_NAME, buttons, defaultButton: (draft?.path || draft?.folder) && bridge ? ACTIONS.saveTo : ACTIONS.besideSources, cancelButton: ACTIONS.cancel
        });
        if (response.buttonReturned === ACTIONS.besideSources) { return besideSources(settings.mode); }
        if (response.buttonReturned !== ACTIONS.saveTo || !bridge) { throw new UserCanceled(); }
        const destination = nativeDestination(bridge, separate, draft);
        if (destination) { return separate || inlineFilename ? destination : nameDestination(app, draft, destination); }
    }
}

function formDetails(note, selection, settingsHelp, ready) {
    return ready ? note : [note, selection, settingsHelp].filter(Boolean).join("\n\n");
}

function previewText(plan, selection, diagnostics, locale) {
    const metadata = message(plan.settings.imageMetadata === "strip" ? "previewStripMetadata" : "previewKeepMetadata", {}, displayPath, locale);
    return [
        metadata,
        pageMarginSummary(plan.settings, locale),
        plan.rasterBudgetLimitedPages ? message("rasterBudgetNotice", { count: plan.rasterBudgetLimitedPages }, displayPath, locale) : "",
        diagnostics?.map((issue) => renderDiagnostic(issue, displayPath, locale)).filter(Boolean).join("\n\n"),
        ...plan.documents.map(({ target, sources }) => [target.kind === "exact-file" && target.occupancy === "occupied" ? "" : targetLine(target, displayPath, locale),
            ...sources.map(displayPath)].filter(Boolean).join("\n")),
        ...destinationNotes(plan.documents, displayPath, locale),
        describeOmissions(selection ?? {}, displayPath, locale)
    ].filter(Boolean).join("\n\n");
}

function previewIssues(issues, locale) {
    return issues?.flatMap((issue) => [renderDiagnostic(issue, displayPath, locale),
        ...(issue.code === ISSUE.outputExists ? [message("exactOutputNextStep")] : [])]).join("\n");
}

function occupiedDestinationInstruction(issues) {
    return issues?.some((issue) => issue.code === ISSUE.outputExists) ? message("exactOutputBlocked") : undefined;
}

function confirmPreview(app, plan, issues, { selection, diagnostics, locale } = {}) {
    const count = plan.documents.length;
    const detail = [previewIssues(issues, locale), previewText(plan, selection, diagnostics, locale)].filter(Boolean).join("\n\n");
    const buttons = [...(issues.length ? [] : [ACTIONS.create]), ACTIONS.changeSettingsOrDestination, ACTIONS.cancel];
    const summary = occupiedDestinationInstruction(issues)
        ?? (issues.length ? message("finishedWithIssues") : message("reviewPdfs", { count }, displayPath, locale));
    const answer = buttons[showDetails(app, { title: APP_NAME, summary, detail, buttons })];
    if (answer === ACTIONS.create) { return true; }
    if (answer === ACTIONS.changeSettingsOrDestination) { return false; }
    throw new UserCanceled();
}

module.exports = { chooseDestination, confirmPreview, formDetails, previewText, previewIssues, occupiedDestinationInstruction };
