"use strict";
const { OperationError } = require("../../core/errors.js");
const { message } = require("../../core/messages.js");

/*
 * Whether AppKit can be reached at all.
 *
 * A bridge that will not take the framework is one that cannot draw anything,
 * and every caller has somewhere else to go: the settings form falls back to
 * the stepwise dialogs, and the progress panel falls back to reporting through
 * the host's own Progress object. Neither fails a run over a widget.
 *
 * It lives here rather than beside either of them because both need it, and a
 * progress panel that had to import the settings form to ask whether AppKit
 * exists would be pointing its dependency at the wrong thing.
 */

const MODAL_UNAVAILABLE = -1001;
const POLICY_ACCESSORY = 1;
const POLICY_PROHIBITED = 2;

function appkitBridge(objc, ns) {
    if (!objc || !ns) {
        return null;
    }

    try {
        objc.import("AppKit");

        return { objc, ns };
    } catch (error) {
        // JXA's observed framework-not-found exception has no numeric code.
        if (error?.name === "Error" && error.message === "nothing found to import") { return null; }
        throw error;
    }
}

function allowWindows(ns) {
    const app = ns.NSApplication.sharedApplication;
    const policy = Number(app.activationPolicy);
    if (policy !== POLICY_PROHIBITED) { return () => undefined; }
    if (!app.setActivationPolicy(POLICY_ACCESSORY)) {
        throw new OperationError(message("finderWindowsUnavailable"));
    }
    return () => app.setActivationPolicy(policy);
}

module.exports = { appkitBridge, allowWindows, MODAL_UNAVAILABLE };
