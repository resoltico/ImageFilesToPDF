"use strict";
const { selectionContext } = require("../../src/core/selection-policy.js");
const { formSpec, defaultAnswers } = require("../../src/finder/quick-action/settings-model.js");
const { readAnswers } = require("../../src/finder/quick-action/settings-model.js");
const { buildForm } = require("../../src/finder/quick-action/appkit.js");
const { WIDGETS } = require("../../src/finder/quick-action/appkit.js");
const { appkitBridge } = require("../../src/finder/quick-action/objc-bridge.js");
const { build: buildProgressPanel, allowWindows } = require("../../src/finder/quick-action/panel.js");
const { detailsAlert, layoutDetails, runDetailsModal } = require("../../src/finder/quick-action/details-dialog.js");
const { conversionForm } = require("../../src/finder/quick-action/conversion-form.js");
const { DEFAULT_SETTINGS } = require("../../src/core/settings.js");
const { chooseDestination, previewText } = require("../../src/finder/quick-action/save-destination.js");
const { checkInvalidTint } = require("./lib/invalid-tint.js");
const SMALLEST_VISIBLE_HEIGHT = 744;
const PNG_TYPE = 4;
const MODAL_SCROLL_DELAY = 0.1;

function requireNative(condition, message) {
    if (!condition) { throw new Error(message); }
}

function measureControl(control, row) {
    requireNative(ObjC.unwrap(control.accessibilityLabel) === row.label, `${row.key}: missing accessible name`);
    requireNative(ObjC.unwrap(control.accessibilityHelp).length > 0, `${row.key}: missing accessible help`);
    if (row.kind === "choice") {
        for (const option of row.options) {
            control.selectItemWithTitle(option.label);
            const needed = Number(control.cell.cellSize.width);
            requireNative(needed <= control.frame.size.width, `${option.label}: needs ${needed}, has ${control.frame.size.width}`);
        }
        control.selectItemAtIndex(row.options.findIndex((option) => option.value === row.value));
    }
}

function measuredControls(built, spec) {
    for (const row of spec.rows) { measureControl(built.controls[row.key], row); }
    const children = built.view.subviews;
    for (let index = 0; index < Number(children.count); index += 1) {
        const child = children.objectAtIndex(index);
        if (child.isKindOfClass($.NSTextField) && !child.editable) {
            requireNative(child.cell.cellSize.width <= child.frame.size.width, `Clipped label or hint: ${ObjC.unwrap(child.stringValue)}`);
        }
    }
}

function nativeForm(scenario) {
    const spec = formSpec(scenario.answers, scenario.problems, scenario.context);
    const built = buildForm({ objc: ObjC, ns: $ }, spec, WIDGETS);
    const alert = WIDGETS.makeAlert($, spec);
    alert.accessoryView = built.view;
    measuredControls(built, spec);
    for (const mode of ["separate", "combined"]) {
        built.controls.mode.selectItemAtIndex(mode === "combined" ? 0 : 1);
        requireNative($.NSApplication.sharedApplication.sendActionToFrom(built.controls.mode.action, built.controls.mode.target, built.controls.mode), "Mode action was not handled");
        requireNative(ObjC.unwrap(built.details.documentView.string) === spec.summaryDetails[mode], "Mode summary is stale");
    }
    built.controls.mode.selectItemAtIndex(scenario.answers.mode === "combined" ? 0 : 1);
    $.NSApplication.sharedApplication.sendActionToFrom(built.controls.mode.action, built.controls.mode.target, built.controls.mode);
    return { alert, details: built.details, controls: built.controls, rows: spec.rows };
}

function checkDetailWidths(view) {
    if (view.isKindOfClass($.NSScrollView)) {
        // Fixed scrollers appear during applet modal layout and reduce the clip width.
        view.scrollerStyle = 0;
        // eslint-disable-next-line no-unused-expressions -- Native zero-argument methods are getter accesses in JXA.
        view.tile;
        const document = view.documentView;
        requireNative(Math.abs(document.frame.size.width - view.contentSize.width) < 1, "Details do not track the clip width; leading characters can be clipped.");
        requireNative(Number(document.visibleRect.origin.x) === 0, "Details are horizontally scrolled.");
        requireNative(Number(document.visibleRect.origin.y) === 0, "Details do not start at the first line.");
        requireNative(Number(view.verticalScroller.doubleValue) === 0, "Details scroller does not start at zero.");
    }
    const children = view.subviews;
    for (let index = 0; index < Number(children.count); index += 1) { checkDetailWidths(children.objectAtIndex(index)); }
}

function writePreview(alert, path) {
    const content = alert.window.contentView;
    // eslint-disable-next-line no-unused-expressions -- Native zero-argument methods are getter accesses in JXA.
    content.layoutSubtreeIfNeeded;
    checkDetailWidths(content);
    const bitmap = content.bitmapImageRepForCachingDisplayInRect(content.bounds);
    content.cacheDisplayInRectToBitmapImageRep(content.bounds, bitmap);
    const png = bitmap.representationUsingTypeProperties(PNG_TYPE, $.NSDictionary.dictionary);
    requireNative(png.writeToFileAtomically(path, true), `Could not write ${path}`);
}

function snapshot(folder, scenario, appearance) {
    const built = scenario.detail ? { alert: detailsAlert($, scenario) } : nativeForm(scenario);
    const { alert } = built;
    alert.window.appearance = $.NSAppearance.appearanceNamed(appearance);
    layoutDetails($, alert, [built.details ?? alert.accessoryView]);
    const path = `${folder}/${scenario.name}-${appearance}.png`;
    const height = Number(alert.window.frame.size.height);
    try {
        for (const row of built.rows ?? []) { if (row.invalid) { checkInvalidTint(built.controls[row.key], row.key, `${folder}/${scenario.name}-${appearance}`); } }
        writePreview(alert, path);
        requireNative(height <= SMALLEST_VISIBLE_HEIGHT, `${scenario.name}: ${height} points exceeds ${SMALLEST_VISIBLE_HEIGHT}`);
    } catch (error) {
        try { writePreview(alert, path); }
        catch (previewError) {
            console.log(JSON.stringify({ tintPreviewFailure: String(previewError) }));
        }
        throw error;
    } finally {
        // eslint-disable-next-line no-unused-expressions -- native zero-argument method
        alert.window.close;
    }
    console.log(JSON.stringify({ scenario: scenario.name, appearance, height, path }));
}

function scenariosFor(longPath) {
    const answers = defaultAnswers();
    const invalid = { ...answers, resolutionLimit: "1018", quality: "101", background: "purple" };
    const {problems} = readAnswers(invalid);
    const preview = (count, folders) => selectionContext({
        images: Array.from({ length: count }, (ignored, index) => ({ folder: folders[index % folders.length] }))
    });
    const common = { answers, problems: [], context: preview(12, ["/Pictures/"]) };
    return [
        { ...common, name: "one-image", context: preview(1, ["/Pictures/"]) },
        { ...common, name: "combined" },
        { ...common, name: "all-invalid-controls", problems: Object.keys(answers).map((key) => ({ key, message: `Correct ${key}.` })) },
        { ...common, name: "separate", answers: { ...answers, mode: "separate", paperSize: "Letter" } },
        { ...common, name: "corrections", answers: invalid, problems },
        { ...common, name: "deep-path-errors", answers: invalid, problems, context: preview(12, [longPath]) },
        { ...common, name: "many-destinations", context: preview(12, Array.from({ length: 12 }, (ignored, index) => `/Volumes/Photos${index}/`)) },
        ...["setup", "confirmation", "rejection", "completion"].map((name) => ({ name, title: "Image Files to PDF", summary: "Review full details.",
            detail: Array.from({ length: 100 }, (ignored, index) => `${index}: ${longPath}`).join("\n"), buttons: ["Continue", "Cancel"] }))
    ];
}

function checkStopControl(appearance) {
    const view = buildProgressPanel($, ObjC);
    view.panel.appearance = $.NSAppearance.appearanceNamed(appearance);
    const accessible = $.NSAccessibilityUnignoredDescendant(view.stop);
    requireNative(String(ObjC.unwrap(accessible.accessibilityRole)) === "AXButton", "Stop is not an accessibility button.");
    view.stop.setButtonType(1);
    requireNative(String(ObjC.unwrap(accessible.accessibilityRole)) === "AXCheckBox", "The legacy toggle negative control did not expose a checkbox.");
    view.stop.setButtonType(7);
    requireNative($.NSApplication.sharedApplication.sendActionToFrom(view.stop.action, view.stop.target, view.stop), "Stop action was not handled.");
    requireNative(!view.stop.enabled && String(ObjC.unwrap(view.stop.title)) === "Stopping…", "Stop request feedback is missing.");
    requireNative(Number(view.stop.cell.cellSize.width) <= Number(view.stop.frame.size.width), "Stopping feedback is clipped.");
    // eslint-disable-next-line no-unused-expressions -- native zero-argument method
    view.panel.close;
}

const SCROLL_TOLERANCE = 0.001;

function checkModalScroll(appearance, initialize) {
    const restore = allowWindows($);
    const alert = detailsAlert($, { title: "Native modal scroll check", summary: "Read full details.",
        detail: Array.from({ length: 40 }, (ignored, index) => `${index}: Generated native modal details.`).join("\n"), buttons: ["OK"] });
    alert.window.appearance = $.NSAppearance.appearanceNamed(appearance);
    const scroll = alert.accessoryView;
    const state = { phase: 0, desired: 0, initial: null, failure: null, callback: null };
    let timer = null;
    state.callback = ObjC.block(["void", ["id"]], () => {
        try {
            if (state.phase === 0) {
                state.initial = Number(scroll.verticalScroller.doubleValue);
                if (initialize) { requireNative(state.initial === 0, "Shown modal details did not start at zero."); }
                else { requireNative(state.initial >= 0 && state.initial <= 1, "The pre-modal-only control did not show a real scroller."); }
                state.phase = 1;
                const middle = (Number(scroll.documentView.frame.size.height) - Number(scroll.contentSize.height)) / 2;
                scroll.contentView.scrollToPoint($.NSMakePoint(0, middle));
                scroll.reflectScrolledClipView(scroll.contentView);
                state.desired = Number(scroll.verticalScroller.doubleValue);
                requireNative(state.desired > 0, "The user-scroll negative control did not move.");
            } else {
                requireNative(Math.abs(Number(scroll.verticalScroller.doubleValue) - state.desired) < SCROLL_TOLERANCE, "Initialization fought later user scrolling.");
                state.phase = 2;
                // eslint-disable-next-line no-unused-expressions -- native zero-argument method
                $.NSApplication.sharedApplication.abortModal;
            }
        } catch (error) {
            state.failure = { error };
            // eslint-disable-next-line no-unused-expressions -- native zero-argument method
            $.NSApplication.sharedApplication.abortModal;
        }
    });
    try {
        timer = $.NSTimer.timerWithTimeIntervalRepeatsBlock(MODAL_SCROLL_DELAY, true, state.callback);
        $.NSRunLoop.currentRunLoop.addTimerForMode(timer, $.NSModalPanelRunLoopMode);
        if (initialize) { runDetailsModal({ objc: ObjC, ns: $ }, alert, [scroll]); }
        else {
            // Retired pre-modal reset is a measured control, not a requirement
            // that future AppKit versions must preserve the old defect.
            layoutDetails($, alert, [scroll]);
            Number(alert.runModal);
        }
        if (state.failure) { throw state.failure.error; }
        requireNative(state.phase === 2, "The actual modal lifecycle was not exercised.");
        console.log(JSON.stringify({ modalInitialization: initialize ? "visible-update" : "pre-modal-only", appearance, initialScroller: state.initial, laterUserScrollRetained: true }));
    } finally {
        // eslint-disable-next-line no-unused-expressions -- native zero-argument methods
        if (timer) { timer.invalidate; }
        // eslint-disable-next-line no-unused-expressions -- native zero-argument method
        alert.window.close;
        state.callback = null;
        restore();
    }
}

function checkChooserCancellation(mode, directory) {
    const application = $.NSApplication.sharedApplication;
    const panels = [];
    const callback = ObjC.block(["void", ["id"]], () => {
        const panel = application.modalWindow;
        if (panel && !panel.isNil() && panel.visible) {
            panels.push(ObjC.unwrap(panel.title));
            application.stopModalWithCode(Number($.NSModalResponseCancel));
        }
    });
    const timer = $.NSTimer.timerWithTimeIntervalRepeatsBlock(MODAL_SCROLL_DELAY, true, callback);
    $.NSRunLoop.currentRunLoop.addTimerForMode(timer, $.NSModalPanelRunLoopMode);
    const buttons = ["Save to…", "Beside Sources"];
    const app = { displayDialog() { return { buttonReturned: buttons.shift() }; } };
    const path = mode === "combined" ? `${directory}/annex.pdf` : directory;
    try {
        const result = chooseDestination(app, { mode }, { path });
        requireNative(result.kind === "beside-sources", "Canceled native chooser did not restore the destination choices.");
        requireNative(panels[0] === "Save to…", "Native chooser was not visible with its title.");
    } finally {
        // eslint-disable-next-line no-unused-expressions -- Native zero-argument method.
        timer.invalidate;
    }
}

function checkConversionForm() {
    const bridge = appkitBridge(ObjC, $);
    const application = $.NSApplication.sharedApplication;
    const windows = [];
    const focus = [];
    const actions = [1002, Number($.NSModalResponseCancel), 1000, 1000];
    const callback = ObjC.block(["void", ["id"]], () => {
        const window = application.modalWindow;
        if (!window || window.isNil() || !window.visible) { return; }
        windows.push(window);
        focus.push(window.initialFirstResponder);
        application.stopModalWithCode(actions.shift());
    });
    const timer = $.NSTimer.timerWithTimeIntervalRepeatsBlock(MODAL_SCROLL_DELAY, true, callback);
    $.NSRunLoop.currentRunLoop.addTimerForMode(timer, $.NSModalPanelRunLoopMode);
    const editor = conversionForm(null);
    try {
        const submitted = editor.present(bridge, formSpec());
        requireNative(submitted.destination.kind === "beside-sources", "Cancel changed the destination.");
        const accepted = editor.preview({ settings: DEFAULT_SETTINGS, documents: [], provisionalNames: false }, []);
        requireNative(accepted, "Create did not accept the current preview.");
        requireNative(windows.length === 4 && ObjC.unwrap(windows[1].title) === "Save to…", "Save to… did not open the native chooser.");
        requireNative(windows[0].isEqual(windows[2]) && windows[2].isEqual(windows[3]), "The conversion form was recreated.");
        requireNative(focus[0].isEqual(focus[2]) && focus[2].isEqual(focus[3]), "The form's keyboard focus target changed.");
    } finally {
        // eslint-disable-next-line no-unused-expressions -- Native zero-argument method.
        timer.invalidate;
    }
}

function nativeControl(view, name, property = "accessibilityLabel") {
    if (ObjC.unwrap(view[property]) === name) { return view; }
    const children = view.subviews;
    for (let index = 0; index < Number(children.count); index += 1) {
        const found = nativeControl(children.objectAtIndex(index), name, property);
        if (found) { return found; }
    }
    return null;
}

function editQuality(window, value) {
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

function checkLiveDraft() {
    const application = $.NSApplication.sharedApplication;
    const bridge = appkitBridge(ObjC, $);
    const editor = conversionForm(null);
    const plan = (settings) => ({ settings, documents: [], provisionalNames: false });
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
    const timer = $.NSTimer.timerWithTimeIntervalRepeatsBlock(MODAL_SCROLL_DELAY, true, callback);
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
            editQuality(window, "999");
            requireNative(button(window, "Preview"), "An invalid live edit should disable Create.");
            editQuality(window, "82");
            requireNative(button(window, "Create"), "Restoring the approved setting should restore Create.");
            const orientation = nativeControl(window.contentView, "Orientation:");
            orientation.selectItemAtIndex(1);
            orientation.sendActionTo(orientation.action, orientation.target);
            requireNative(button(window, "Preview"), "Changing a native pop-up should disable Create.");
            editQuality(window, "36");
            requireNative(button(window, "Preview") && !button(window, "Create"), "Create stayed visible while typing.");
            expecting = "Preview from the edited field";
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

function checkPreviewCopy() {
    const intended = "/case/été.pdf";
    const mixed = "/case/دفتر-אב.png";
    const detail = previewText({ settings: DEFAULT_SETTINGS, documents: [{ intended, sources: [mixed] }] });
    const alert = detailsAlert($, { title: "Preview", summary: "Review", detail, buttons: ["OK"] });
    const text = alert.accessoryView.documentView;
    const pasteboard = $.NSPasteboard.pasteboardWithUniqueName;
    try {
        requireNative(text.selectable, "Preview text is not selectable.");
        const pathOffset = detail.indexOf(intended);
        requireNative(pathOffset >= 0, "The preview did not display the intended path.");
        const start = detail.lastIndexOf("\n", pathOffset) + 1;
        const end = detail.indexOf("\n", pathOffset);
        text.setSelectedRange($.NSMakeRange(start, end - start));
        requireNative(text.writeSelectionToPasteboardTypes(pasteboard, text.writablePasteboardTypes), "Could not copy the path.");
        requireNative(ObjC.unwrap(pasteboard.stringForType($.NSPasteboardTypeString)) === intended, "The copied path has extra marks.");
        requireNative(detail.split("\n").includes(`\u2068${mixed}\u2069`), "The mixed-direction source lacks isolation.");
        console.log("Native preview copy preserves the exact LTR Unicode path and isolates the RTL source.");
    } finally {
        // eslint-disable-next-line no-unused-expressions -- Native zero-argument method.
        pasteboard.releaseGlobally;
    }
}

function run(input) {
    requireNative(Boolean(appkitBridge(ObjC, $)), "Native UI frameworks are unavailable.");
    // eslint-disable-next-line no-unused-expressions -- Native zero-argument methods are getter accesses in JXA.
    $.NSApplication.sharedApplication;
    for (const mode of ["combined", "separate"]) { checkChooserCancellation(mode, String(input[0])); }
    checkConversionForm();
    checkLiveDraft();
    checkPreviewCopy();
    const scenarios = scenariosFor(String(input[1]));
    for (const appearance of ["NSAppearanceNameAqua", "NSAppearanceNameDarkAqua"]) {
        const name = ObjC.unwrap($[appearance]);
        checkStopControl(name);
        checkModalScroll(name, false);
        checkModalScroll(name, true);
        for (const scenario of scenarios) { snapshot(String(input[0]), scenario, name); }
    }
    return "macOS form integration passed";
}
module.exports = { run };
