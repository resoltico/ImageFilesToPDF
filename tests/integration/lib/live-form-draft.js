"use strict";

const { conversionForm } = require("../../../src/finder/quick-action/conversion-form.js");
const { formSpec } = require("../../../src/finder/quick-action/settings-model.js");
const { appkitBridge } = require("../../../src/finder/quick-action/objc-bridge.js");
const { DEFAULT_SETTINGS } = require("../../../src/core/settings.js");

const CUSTOM_FORM = { ...DEFAULT_SETTINGS, paperSize: "Custom", fitMode: "actual-size",
    customWidthMicrometres: "127.125", customHeightMicrometres: "200.5", physicalPpi: "300" };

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

function button(window, title) { return nativeControl(window.contentView, title, "title"); }

function choose(window, label, value) {
    const control = nativeControl(window.contentView, label);
    control.selectItemWithTitle(value);
    control.sendActionTo(control.action, control.target);
}

function checkActiveRows(window, requireNative, appearance, maximumHeight) {
    window.appearance = $.NSAppearance.appearanceNamed(appearance);
    const destination = nativeControl(window.contentView, "Destination:");
    choose(window, "PDF files:", "Separate PDFs — one page per image");
    requireNative(ObjC.unwrap(destination.accessibilityHelp).includes("separate PDFs"), "Destination help did not follow grouping.");
    choose(window, "PDF files:", "One PDF — one image per page");
    requireNative(ObjC.unwrap(destination.accessibilityHelp).includes("combined PDF"), "Combined destination help did not return.");
    choose(window, "Paper size:", "US Letter");
    choose(window, "Image placement:", "Fit (allow enlargement)");
    const width = nativeControl(window.contentView, "Custom paper width:");
    const density = nativeControl(window.contentView, "Actual size density:");
    requireNative(width.hidden && density.hidden, "Inactive settings still appear in the integrated form.");
    requireNative(button(window, "Preview").enabled, "Inactive settings still block Preview.");
    choose(window, "Paper size:", "Custom");
    choose(window, "Image placement:", "Actual size");
    requireNative(!width.hidden && !density.hidden, "Reactivated settings did not return.");
    requireNative(ObjC.unwrap(width.stringValue) === "127.125" && ObjC.unwrap(density.stringValue) === "300", "An inactive setting lost its draft value.");
    const height = Number(window.frame.size.height);
    requireNative(height <= maximumHeight, `Integrated conversion form exceeds ${maximumHeight} points: ${height}.`);
    choose(window, "Paper size:", "A4");
    choose(window, "Image placement:", "Fit (allow enlargement)");
}

function details(window) {
    return ObjC.unwrap(nativeControl(window.contentView, "Full details (selectable and scrollable)").string);
}

function checkMarginExplanation(window, requireNative) {
    requireNative(details(window).includes("percentage of the page’s shorter side"), "The Finder draft lost the minimum margin explanation.");
}

function editMargin(window, requireNative) {
    requireNative(button(window, "Create"), "The initial preview has no Create action.");
    const margin = nativeControl(window.contentView, "Minimum margin:");
    margin.selectItemAtIndex(1);
    margin.sendActionTo(margin.action, margin.target);
    requireNative(button(window, "Preview") && !button(window, "Create"), "Changing the margin should require Preview.");
    checkMarginExplanation(window, requireNative);
}

function sendReturn(window) {
    const event = $.NSEvent.keyEventWithTypeLocationModifierFlagsTimestampWindowNumberContextCharactersCharactersIgnoringModifiersIsARepeatKeyCode(
        $.NSEventTypeKeyDown, $.NSMakePoint(0, 0), 0, 0, window.windowNumber, $(), "\r", "\r", false, 36
    );
    window.sendEvent(event);
}

function checkLiveDraft(requireNative, modalDelay, appearance, maximumHeight) {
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
    try {
        withAction((window) => {
            checkActiveRows(window, requireNative, appearance, maximumHeight);
            application.stopModalWithCode(1000);
        }, () => editor.present(bridge, formSpec(CUSTOM_FORM)));
        const accepted = withAction((window) => {
            editMargin(window, requireNative);
            editQuality(window, "999", requireNative);
            const preview = button(window, "Preview");
            requireNative(preview && !preview.enabled, "An invalid live edit must disable Preview.");
            checkMarginExplanation(window, requireNative);
            const quality = nativeControl(window.contentView, "JPEG quality:");
            requireNative(ObjC.unwrap(quality.accessibilityHelp).includes("must be a whole number"), "Live errors must update accessibility help.");
            requireNative(nativeControl(window.contentView, "InvalidSettingFill", "identifier"), "Live errors must tint the field.");
            requireNative(window.firstResponder.isEqual(quality.currentEditor), "Typing a bad value moved keyboard focus.");
            act = (correction) => {
                const field = nativeControl(correction.contentView, "JPEG quality:");
                requireNative(correction.firstResponder.isEqual(field.currentEditor), "Return left the invalid setting field.");
                editQuality(correction, "82", requireNative);
                requireNative(button(correction, "Preview").enabled, "Correcting the setting must enable Preview.");
                requireNative(!nativeControl(correction.contentView, "InvalidSettingFill", "identifier"), "A corrected value still has an invalid tint.");
                requireNative(!ObjC.unwrap(field.accessibilityHelp).includes("must be a whole number"), "A corrected value still exposes an error.");
                editQuality(correction, "36", requireNative);
                requireNative(button(correction, "Preview") && !button(correction, "Create"), "Create stayed visible while typing.");
                expecting = "Preview from the edited field";
                sendReturn(correction);
            };
            expecting = "editing the invalid field";
            sendReturn(window);
        }, () => editor.preview(plan(DEFAULT_SETTINGS), []));
        requireNative(!accepted, "Return created from stale consent.");
        const { settings } = editor.present(bridge, formSpec());
        requireNative(settings.quality === 36 && settings.marginPercent === "5", "Return did not submit the edited draft.");
        const approved = withAction((window) => {
            requireNative(button(window, "Create"), "Fresh engine preview should enable Create.");
            requireNative(details(window).includes("Minimum margin: 5%."), "The renewed preview has no effective margin.");
            expecting = "Create after the renewed preview";
            sendReturn(window);
        }, () => editor.preview(plan(settings), []));
        requireNative(approved, "Return did not accept the refreshed preview.");
    } finally {
        // eslint-disable-next-line no-unused-expressions -- Native zero-argument method.
        timer.invalidate;
    }
}

module.exports = { checkLiveDraft };
