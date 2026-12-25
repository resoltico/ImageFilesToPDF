"use strict";
const { modeController, readControls, runWithEdits } = require("./form-events.js");
const { message } = require("../../core/messages.js");

const ROW_HEIGHT = 28;
const LABEL_WIDTH = 140;
const CONTROL_WIDTH = 320;
const NUMBER_WIDTH = 70;

// Preset captions and editable custom hex share one control.
const COLOR_WIDTH = 190;
const CONTROL_HEIGHT = 24;
const HINT_HEIGHT = 16;
const GAP = 10;
const HINT_GAP = 8;
const PADDING = 6;

// Padding sits above and below; a hint is centered against its field.
const BOTH_EDGES = 2;
const HALVES = 2;

const CONTROL_LEFT = LABEL_WIDTH + GAP;
const FORM_WIDTH = CONTROL_LEFT + CONTROL_WIDTH;

function hintRect(rect, controlWidth) {
    const left = CONTROL_LEFT + controlWidth + HINT_GAP;

    return {
        left,
        bottom: rect.bottom + (CONTROL_HEIGHT - HINT_HEIGHT) / HALVES,
        width: FORM_WIDTH - left,
        height: HINT_HEIGHT
    };
}

function rowRect(index, rowCount, left, width) {
    return {
        left,
        bottom: PADDING + (rowCount - index - 1) * ROW_HEIGHT,
        width,
        height: CONTROL_HEIGHT
    };
}

function formSize(rowCount) {
    return {
        width: FORM_WIDTH,
        height: rowCount * ROW_HEIGHT + PADDING * BOTH_EDGES
    };
}

function labelRect(index, rowCount) {
    return rowRect(index, rowCount, 0, LABEL_WIDTH);
}

function controlRect(index, rowCount) {
    return rowRect(index, rowCount, CONTROL_LEFT, CONTROL_WIDTH);
}

const HINT_FONT_SIZE = 11;
// NSTextAlignmentRight and NSLineBreakByTruncatingTail.
const ALIGN_RIGHT = 1;
const TRUNCATE_TAIL = 4;

function makeView(ns, width, height) {
    return ns.NSView.alloc.initWithFrame(ns.NSMakeRect(0, 0, width, height));
}

function makeLabel(ns, text, rect) {
    const label = ns.NSTextField.alloc.initWithFrame(
        ns.NSMakeRect(rect.left, rect.bottom, rect.width, rect.height)
    );

    label.stringValue = text;
    label.editable = false;
    label.bezeled = false;
    label.drawsBackground = false;
    label.selectable = false;
    // Right against the controls, which is how a macOS form associates a
    // name with the thing it names.
    label.alignment = ALIGN_RIGHT;
    label.lineBreakMode = TRUNCATE_TAIL;

    return label;
}

function makeHint(ns, text, rect) {
    const hint = ns.NSTextField.alloc.initWithFrame(
        ns.NSMakeRect(rect.left, rect.bottom, rect.width, rect.height)
    );

    hint.stringValue = text;
    hint.editable = false;
    hint.bezeled = false;
    hint.drawsBackground = false;
    hint.selectable = false;
    hint.font = ns.NSFont.systemFontOfSize(HINT_FONT_SIZE);
    hint.textColor = ns.NSColor.secondaryLabelColor;
    hint.lineBreakMode = TRUNCATE_TAIL;

    return hint;
}

function makePopup(ns, rect) {
    return ns.NSPopUpButton.alloc.initWithFramePullsDown(
        ns.NSMakeRect(rect.left, rect.bottom, rect.width, rect.height),
        false
    );
}

function addPopupItem(popup, option) {
    popup.addItemWithTitle(option.label);

    popup.lastItem.representedObject = option.value;
    return popup.lastItem;
}

function markHintInvalid(ns, hint, invalid) {
    hint.textColor = invalid ? ns.NSColor.systemRedColor : ns.NSColor.secondaryLabelColor;
}

function makeAlert(ns, spec) {
    const alert = ns.NSAlert.alloc.init;

    alert.messageText = spec.title;
    alert.informativeText = spec.detail;

    for (const button of spec.buttons) {
        alert.addButtonWithTitle(button);
    }

    return alert;
}

function makeField(ns, text, rect) {
    const field = ns.NSTextField.alloc.initWithFrame(
        ns.NSMakeRect(rect.left, rect.bottom, rect.width, rect.height)
    );

    field.stringValue = text;

    return field;
}

function makeColorCombo(ns, row, rect) {
    const combo = ns.NSComboBox.alloc.initWithFrame(
        ns.NSMakeRect(rect.left, rect.bottom, rect.width, rect.height)
    );

    combo.usesDataSource = false;
    combo.editable = true;
    combo.completes = false;
    combo.numberOfVisibleItems = row.options.length;
    combo.addItemsWithObjectValues(
        ns(row.options.map((option) => option.label))
    );
    combo.stringValue = row.value;
    combo.setAccessibilityLabel(row.label);

    return combo;
}

const { markInvalid } = require("./invalid-fill.js");

function addChoice(context, row, rect) {
    const { ns, widgets, view } = context;
    const popup = widgets.makePopup(ns, rect);

    for (const option of row.options) {
        widgets.addPopupItem(popup, option);
    }

    popup.selectItemAtIndex(row.options.findIndex((option) => option.value === row.value));
    view.addSubview(popup);

    return { control: popup };
}

function addTyped(context, row, rect, control) {
    const { ns, widgets, view } = context;
    const { width, make } = control;
    const field = make({ ...rect, width });
    const hint = widgets.makeHint(ns, row.hint, hintRect(rect, width));

    view.addSubview(field);
    view.addSubview(hint);

    return { control: field, hint };
}

function addColor(context, row, rect) {
    return addTyped(context, row, rect, {
        width: COLOR_WIDTH,
        make: (frame) => context.widgets.makeColorCombo(context.ns, row, frame)
    });
}

function addNumber(context, row, rect) {
    return addTyped(context, row, rect, {
        width: NUMBER_WIDTH,
        make: (frame) => context.widgets.makeField(context.ns, row.value, frame)
    });
}
function addText(context, row, rect) {
    const control = context.widgets.makeField(context.ns, row.value, rect);
    context.view.addSubview(control);
    return { control };
}

const ROUNDED_BEZEL = 1;

function addAction({ ns, view }, row, rect) {
    const control = ns.NSButton.alloc.initWithFrame(ns.NSMakeRect(rect.left, rect.bottom, rect.width, rect.height));
    control.title = row.value;
    control.tag = row.response;
    control.bezelStyle = ROUNDED_BEZEL;
    view.addSubview(control);
    return { control };
}

const ADD_ROW = {
    action: addAction,
    text: addText,
    choice: addChoice,
    color: addColor,
    number: addNumber
};

const DETAIL_GAP = 10;
// Keep settings and destination controls visible on the smallest supported
// window. Full selection and help remain selectable in the scrolling note.
const SETTINGS_DETAIL_HEIGHT = 88;

function buildForm(bridge, spec, widgets) {
    const rowCount = spec.rows.length;
    const { width, height } = formSize(rowCount);
    const view = widgets.makeView(bridge.ns, width, height + SETTINGS_DETAIL_HEIGHT + DETAIL_GAP);
    const details = widgets.makeDetails(bridge.ns, spec.fullDetail, {
        left: 0, bottom: height + DETAIL_GAP, width, height: SETTINGS_DETAIL_HEIGHT
    });
    view.addSubview(details);
    const context = { ns: bridge.ns, objc: bridge.objc, widgets, view };
    const controls = {};
    const renderProblems = {};
    const rowViews = {};

    spec.rows.forEach((row, index) => {
        const label = widgets.makeLabel(bridge.ns, row.label, labelRect(index, rowCount));
        view.addSubview(label);

        const { control, hint } = ADD_ROW[row.kind](
            context,
            row,
            controlRect(index, rowCount)
        );

        control.setAccessibilityLabel(row.label);
        const rule = row.hint ?? row.options.map((option) => option.label).join("; ");
        let clearInvalid = null;
        let previous = null;
        renderProblems[row.key] = (problem) => {
            if (previous === problem) { return; }
            if (problem && !previous) { clearInvalid = widgets.markInvalid(bridge.ns, control, bridge.objc); }
            if (!problem && previous) { clearInvalid(); clearInvalid = null; }
            if (hint) { widgets.markHintInvalid(bridge.ns, hint, Boolean(problem)); }
            control.setAccessibilityHelp([problem, rule].filter(Boolean).join(" "));
            previous = problem;
        };
        renderProblems[row.key](row.invalid ? message("finderInvalidValue") : "");
        controls[row.key] = control;
        rowViews[row.key] = [label, control, hint].filter(Boolean);
    });

    const built = {
        view, controls, details,
        setRowVisible(key, visible) { for (const widget of rowViews[key]) { widget.hidden = !visible; } },
        showProblems(problems) {
            const byField = new Map(problems?.map((issue) => [issue.field ?? issue.key, issue.message]));
            for (const { key } of spec.rows) { renderProblems[key](byField.get(key) ?? ""); }
            return spec.rows.find((row) => byField.has(row.key))?.key;
        }
    };
    built.controller = modeController(bridge, built, spec);
    return built;
}

const { MODAL_UNAVAILABLE } = require("./objc-bridge.js");
const { makeDetails, runDetailsModal } = require("./details-dialog.js");

const WIDGETS = {
    makeDetails,
    makeView,
    makeLabel,
    makeHint,
    makePopup,
    addPopupItem,
    makeField,
    makeColorCombo,
    markInvalid,
    markHintInvalid,
    makeAlert
};

const FIRST_BUTTON = 1000;

function settingsModal(bridge, spec, widgets = WIDGETS) {
    const built = buildForm(bridge, spec, widgets);
    const { view, controls } = built;
    const alert = widgets.makeAlert(bridge.ns, spec);
    alert.accessoryView = view;
    const focus = spec.rows.find((row) => row.invalid) ?? spec.rows.find((row) => row.kind === "number");
    alert.window.initialFirstResponder = controls[focus.key];
    const run = () => runDetailsModal(bridge, alert, [built.details]);
    return { built, alert, setRowVisible: built.setRowVisible,
        run: (changed) => changed ? runWithEdits(bridge, { spec, built, primary: alert.buttons.objectAtIndex(0) }, run, changed) : run(),
        showProblems(problems, focusInvalid = false) {
            const first = built.showProblems(problems);
            if (focusInvalid && first) {
                alert.window.initialFirstResponder = controls[first];
                alert.window.makeFirstResponder(controls[first]);
            }
        },
        answers: (commit = true) => readControls(bridge, spec, controls, commit) };
}

function presentForm(bridge, spec, widgets = WIDGETS) {
    const modal = settingsModal(bridge, spec, widgets);
    const response = modal.run();
    if (response === MODAL_UNAVAILABLE) { return null; }
    return response === FIRST_BUTTON ? { answers: modal.answers() } : { canceled: true };
}

module.exports = { buildForm, presentForm, settingsModal, WIDGETS };
