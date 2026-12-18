"use strict";

const { ACTIONS, message } = require("../core/messages.js");
const { OperationError, errorMessage } = require("../core/errors.js");
const { APP_NAME } = require("../core/product.js");
const { displayPath } = require("../core/display-path.js");
const { acknowledgeStartup } = require("./ui-startup.js");
const { runQuickAction } = require("./quick-action/main.js");
const { appkitBridge, allowWindows } = require("./quick-action/objc-bridge.js");

function reportFailure(error) {
    const app = Application.currentApplication();
    app.includeStandardAdditions = true;
    app.displayDialog(`${message("finderInterfaceFailed")}\n\n${displayPath(errorMessage(error))}`,
        { withTitle: APP_NAME, buttons: [ACTIONS.okay] });
}

function run() {
    const items = globalThis.iftpFinderInputs;
    if (!Array.isArray(items) || items.some((item) => typeof item !== "string")) {
        throw new OperationError(message("finderScriptInvalidInput"));
    }
    const bridge = appkitBridge(globalThis.ObjC, globalThis.$);
    const restore = bridge ? allowWindows(bridge.ns) : null;
    try {
        ObjC.import("Foundation");
        // This accessory process was launched for an explicit Finder command.
        // This selector is available on the supported macOS 13.5 floor.
        bridge?.ns.NSApplication.sharedApplication.activateIgnoringOtherApps(true);
        acknowledgeStartup($);
        try { runQuickAction(items); }
        catch (error) { reportFailure(error); }
    } finally { restore?.(); }
}

module.exports = { run };
