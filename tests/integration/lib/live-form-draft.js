"use strict";

const { conversionForm } = require("../../../src/finder/quick-action/conversion-form.js");
const { formSpec } = require("../../../src/finder/quick-action/settings-model.js");
const { appkitBridge } = require("../../../src/finder/quick-action/objc-bridge.js");
const { DEFAULT_SETTINGS } = require("../../../src/core/settings.js");

function nativeControl(view, name, property = "accessibilityLabel") {
    if (ObjC.unwrap(view[property]) === name) { return view; }
    const children = view.subviews;
    for (let index = 0; index < Number(children.count); index += 1) {
        const found = nativeControl(children.objectAtIndex(index), name, property);
        if (found) { return found; }
    }
    return null;
}

function editQuality(window, value, requireNative) {
    const field = nativeControl(window.contentView, "JPEG quality:");
    requireNative(field && window.makeFirstResponder(field), "Could not focus the native JPEG quality field.");
    const text = field.currentEditor;
    const range = $.NSMakeRange(0, ObjC.unwrap(text.string).length);
    text.setSelectedRange(range);
    text.insertTextReplacementRange($(value), range);
    requireNative(ObjC.unwrap(text.string) === value, "The native field editor did not contain the new quality.");
}

function sendReturn(window) {
    const event = $.NSEvent.keyEventWithTypeLocationModifierFlagsTimestampWindowNumberContextCharactersCharactersIgnoringModifiersIsARepeatKeyCode(
        $.NSEventTypeKeyDown, $.NSMakePoint(0, 0), 0, 0, window.windowNumber, $(), "\r", "\r", false, 36
    );
    window.sendEvent(event);
}

function checkLiveDraft(requireNative, modalDelay) {
    const application = $.NSApplication.sharedApplication;
    const bridge = appkitBridge(ObjC, $);
    const editor = conversionForm(null);
    const plan = (settings) => ({ settings, documents: [] });
    let act = null;
    let idle = 0;
    let failure = null;
    let expecting = "opening";
    const callback = ObjC.block(["void", ["id"]], () => {
        const window = application.modalWindow;
        if (!window || window.isNil() || !window.visible) { return; }
        try {
            if (act) { const next = act; act = null; next(window); }
            else {
                idle += 1;
                if (idle > 25) { throw new Error(`Return did not activate ${expecting}.`); }
            }
        } catch (error) {
            failure = error;
            // eslint-disable-next-line no-unused-expressions -- Native zero-argument method.
            application.abortModal;
        }
    });
    const timer = $.NSTimer.timerWithTimeIntervalRepeatsBlock(modalDelay, true, callback);
    $.NSRunLoop.currentRunLoop.addTimerForMode(timer, $.NSModalPanelRunLoopMode);
    const withAction = (action, perform) => {
        act = action;
        idle = 0;
        try {
            const result = perform();
            if (failure) { throw failure; }
            return result;
        } catch (error) { throw failure ?? error; }
    };
    const button = (window, title) => nativeControl(window.contentView, title, "title");
    try {
        withAction(() => application.stopModalWithCode(1000), () => editor.present(bridge, formSpec()));
        const accepted = withAction((window) => {
            requireNative(button(window, "Create"), "The initial preview has no Create action.");
            editQuality(window, "999", requireNative);
            requireNative(button(window, "Preview"), "An invalid live edit should disable Create.");
            const quality = nativeControl(window.contentView, "JPEG quality:");
            requireNative(ObjC.unwrap(quality.accessibilityHelp).includes("must be a whole number"), "Live errors must update accessibility help.");
            requireNative(nativeControl(window.contentView, "InvalidSettingFill", "identifier"), "Live errors must tint the field.");
            requireNative(window.firstResponder.isEqual(quality.currentEditor), "Typing a bad value moved keyboard focus.");
            act = (correction) => {
                const field = nativeControl(correction.contentView, "JPEG quality:");
                requireNative(correction.initialFirstResponder.isEqual(field), "Submit did not focus the first invalid field.");
                editQuality(correction, "82", requireNative);
                requireNative(button(correction, "Preview"), "Restoring the prior setting must still require another preview.");
                requireNative(!nativeControl(correction.contentView, "InvalidSettingFill", "identifier"), "A corrected value still has an invalid tint.");
                requireNative(!ObjC.unwrap(field.accessibilityHelp).includes("must be a whole number"), "A corrected value still exposes an error.");
                const orientation = nativeControl(correction.contentView, "Orientation:");
                orientation.selectItemAtIndex(1);
                orientation.sendActionTo(orientation.action, orientation.target);
                requireNative(button(correction, "Preview"), "Changing a native pop-up should disable Create.");
                editQuality(correction, "36", requireNative);
                requireNative(button(correction, "Preview") && !button(correction, "Create"), "Create stayed visible while typing.");
                expecting = "Preview from the edited field";
                sendReturn(correction);
            };
            expecting = "the correction round";
            sendReturn(window);
        }, () => editor.preview(plan(DEFAULT_SETTINGS), []));
        requireNative(!accepted, "Return created from stale consent.");
        const { settings } = editor.present(bridge, formSpec());
        requireNative(settings.quality === 36 && settings.orientation === "Landscape", "Return did not submit the edited draft.");
        const approved = withAction((window) => {
            requireNative(button(window, "Create"), "Fresh engine preview should enable Create.");
            expecting = "Create after the renewed preview";
            sendReturn(window);
        }, () => editor.preview(plan(settings), []));
        requireNative(approved, "Return did not accept the refreshed preview.");
        console.log("Native field editing, pop-up changes and Return used current preview consent.");
    } finally {
        // eslint-disable-next-line no-unused-expressions -- Native zero-argument method.
        timer.invalidate;
    }
}

module.exports = { checkLiveDraft };
