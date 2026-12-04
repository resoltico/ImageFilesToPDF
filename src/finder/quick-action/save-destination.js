"use strict";

const { APP_NAME } = require("../../core/product.js");
const { AUTOMATIC_DESTINATION } = require("../../core/conversion-request.js");
const { isSeparateMode } = require("../../core/settings.js");
const { describeOmissions } = require("../../core/selection-policy.js");
const { message, renderDiagnostic } = require("../../core/messages.js");
const { UserCanceled, OperationError } = require("../../core/errors.js");
const { dirname, basename } = require("../../core/paths.js");
const { displayPath } = require("../../core/display-path.js");
const { targetLine } = require("../../core/plan-diagnostics.js");
const { showDetails } = require("./details-dialog.js");
const { appkitBridge } = require("./objc-bridge.js");

function nativeDestination(bridge, separate, draft) {
    const { ns, objc } = bridge;
    const panel = separate ? ns.NSOpenPanel.openPanel : ns.NSSavePanel.savePanel;
    panel.title = "Save to…";
    panel.message = separate ? "Choose an existing folder for the PDFs." : "Choose a new PDF filename. Existing entries are protected.";
    if (separate) {
        panel.canChooseFiles = false;
        panel.canChooseDirectories = true;
        panel.allowsMultipleSelection = false;
        panel.canCreateDirectories = false;
    } else {
        panel.allowedFileTypes = ["pdf"];
        panel.allowsOtherFileTypes = false;
        panel.canCreateDirectories = false;
        panel.nameFieldStringValue = draft?.path ? basename(draft.path) : "Images.pdf";
    }
    if (draft?.path) {
        panel.directoryURL = ns.NSURL.fileURLWithPath(separate ? draft.path : dirname(draft.path));
    }
    if (Number(panel.runModal) !== Number(ns.NSModalResponseOK)) { return null; }
    const path = objc.unwrap(panel.URL.path);
    if (typeof path !== "string" || path === "") { throw new OperationError(message("destinationNotLocal")); }
    return { kind: separate ? "directory" : "file", path };
}

function chooseDestination(app, settings, draft,
    bridge = appkitBridge(globalThis.ObjC, globalThis.$)) {
    for (;;) {
        const buttons = ["Beside Sources", ...(bridge ? ["Save to…"] : []), "Cancel"];
        const separate = isSeparateMode(settings);
        const response = app.displayDialog(separate ? "Choose where to save the separate PDFs." : "Choose where to save the combined PDF.", {
            withTitle: APP_NAME, buttons, defaultButton: draft?.path && bridge ? "Save to…" : "Beside Sources", cancelButton: "Cancel"
        });
        if (response.buttonReturned === "Beside Sources") { return AUTOMATIC_DESTINATION; }
        if (response.buttonReturned !== "Save to…" || !bridge) { throw new UserCanceled(); }
        const destination = nativeDestination(bridge, separate, draft);
        if (destination) { return destination; }
    }
}

function previewText(plan, selection, diagnostics, locale) {
    const metadata = message(plan.settings.imageMetadata === "strip" ? "previewStripMetadata" : "previewKeepMetadata", {}, displayPath, locale);
    return [
        metadata,
        diagnostics?.map((issue) => renderDiagnostic(issue, displayPath, locale)).filter(Boolean).join("\n\n"),
        ...plan.documents.map(({ target, sources }) => [targetLine(target, displayPath, locale), ...sources.map(displayPath)].join("\n")),
        describeOmissions(selection ?? {}, displayPath, locale)
    ].filter(Boolean).join("\n\n");
}

function confirmPreview(app, plan, issues, { selection, diagnostics, locale } = {}) {
    const count = plan.documents.length;
    const detail = [previewText(plan, selection, diagnostics, locale), ...issues.map((issue) => renderDiagnostic(issue, displayPath, locale))].join("\n\n");
    const buttons = [...(issues.length ? [] : ["Create"]), "Change Settings or Destination", "Cancel"];
    const answer = buttons[showDetails(app, { title: APP_NAME, summary: issues.length ? message("finishedWithIssues") : message("reviewPdfs", { count }, displayPath, locale), detail, buttons })];
    if (answer === "Create") { return true; }
    if (answer === "Change Settings or Destination") { return false; }
    throw new UserCanceled();
}

module.exports = { chooseDestination, confirmPreview, nativeDestination, previewText };
