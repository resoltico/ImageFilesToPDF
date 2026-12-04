"use strict";

const { APP_NAME } = require("../../core/product.js");
const { besideSources } = require("../../core/conversion-request.js");
const { isSeparateMode } = require("../../core/settings.js");
const { describeOmissions } = require("../../core/selection-policy.js");
const { message, renderDiagnostic } = require("../../core/messages.js");
const { ISSUE } = require("../../core/outcomes.js");
const { UserCanceled, OperationError } = require("../../core/errors.js");
const { displayPath } = require("../../core/display-path.js");
const { targetLine } = require("../../core/plan-diagnostics.js");
const { showDetails } = require("./details-dialog.js");
const { appkitBridge } = require("./objc-bridge.js");

function nativeDestination(bridge, separate, draft) {
    const { ns, objc } = bridge;
    const panel = ns.NSOpenPanel.openPanel;
    panel.title = "Save to…";
    panel.message = "Choose an existing folder for the PDFs.";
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

function chooseDestination(app, settings, draft,
    bridge = appkitBridge(globalThis.ObjC, globalThis.$)) {
    for (;;) {
        const buttons = ["Beside Sources", ...(bridge ? ["Save to…"] : []), "Cancel"];
        const separate = isSeparateMode(settings);
        const response = app.displayDialog(separate ? "Choose where to save the separate PDFs." : "Choose where to save the combined PDF.", {
            withTitle: APP_NAME, buttons, defaultButton: (draft?.path || draft?.folder) && bridge ? "Save to…" : "Beside Sources", cancelButton: "Cancel"
        });
        if (response.buttonReturned === "Beside Sources") { return besideSources(settings.mode); }
        if (response.buttonReturned !== "Save to…" || !bridge) { throw new UserCanceled(); }
        const destination = nativeDestination(bridge, separate, draft);
        if (destination && !separate) {
            const answer = app.displayDialog(message("destinationFileRequired"), {
                withTitle: APP_NAME, defaultAnswer: draft?.filename ?? "Images.pdf", buttons: ["Continue", "Cancel"],
                defaultButton: "Continue", cancelButton: "Cancel"
            });
            return { ...destination, filename: answer.textReturned };
        }
        if (destination) { return destination; }
    }
}

function previewText(plan, selection, diagnostics, locale) {
    const metadata = message(plan.settings.imageMetadata === "strip" ? "previewStripMetadata" : "previewKeepMetadata", {}, displayPath, locale);
    return [
        metadata,
        diagnostics?.map((issue) => renderDiagnostic(issue, displayPath, locale)).filter(Boolean).join("\n\n"),
        ...plan.documents.map(({ target, sources }) => [target.kind === "exact-file" && target.occupancy === "occupied" ? "" : targetLine(target, displayPath, locale),
            ...sources.map(displayPath)].filter(Boolean).join("\n")),
        describeOmissions(selection ?? {}, displayPath, locale)
    ].filter(Boolean).join("\n\n");
}

function previewIssues(issues, locale) {
    return issues?.flatMap((issue) => [renderDiagnostic(issue, displayPath, locale),
        ...(issue.code === ISSUE.outputExists ? [message("exactOutputNextStep")] : [])]).join("\n");
}

function confirmPreview(app, plan, issues, { selection, diagnostics, locale } = {}) {
    const count = plan.documents.length;
    const detail = [previewText(plan, selection, diagnostics, locale), previewIssues(issues, locale)].filter(Boolean).join("\n\n");
    const buttons = [...(issues.length ? [] : ["Create"]), "Change Settings or Destination", "Cancel"];
    const answer = buttons[showDetails(app, { title: APP_NAME, summary: issues.length ? message("finishedWithIssues") : message("reviewPdfs", { count }, displayPath, locale), detail, buttons })];
    if (answer === "Create") { return true; }
    if (answer === "Change Settings or Destination") { return false; }
    throw new UserCanceled();
}

module.exports = { chooseDestination, confirmPreview, nativeDestination, previewText, previewIssues };
