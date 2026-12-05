"use strict";

/*
 * The AppKit objects the widget layer builds, as plain recorders.
 *
 * Zero-argument ObjC methods are getters here, because that is how JXA
 * invokes them: `alert.runModal` runs the modal, it does not describe it.
 */

function makeView(rect) {
    const view = { kind: "view", rect, subviews: [] };

    view.addSubview = (child) => { child.superview = view; return view.subviews.push(child); };
    view.addSubviewPositionedRelativeTo = (child, order, sibling) => {
        child.superview = view; child.order = order; child.relativeTo = sibling;
        view.subviews.splice(view.subviews.indexOf(sibling) + 1, 0, child);
    };
    view.setAccessibilityElement = (value) => { view.accessibilityElement = value; };
    Object.defineProperty(view, "removeFromSuperview", { get() {
        const parent = view.superview;
        if (parent) { parent.subviews.splice(parent.subviews.indexOf(view), 1); }
        return undefined;
    } });

    return view;
}

/*
 * committed counts validateEditing, which is how the form takes what is being
 * typed out of the field editor before reading it.
 */
function commitCounter(control) {
    Object.defineProperty(control, "frame", { get: () => control.rect, set: (frame) => { control.rect = frame; } });
    control.bounds = { left: 0, bottom: 0, width: control.rect.width, height: control.rect.height };
    control.layer = { sublayers: [], addSublayer(layer) { this.sublayers.push(layer); } };
    control.setAccessibilityLabel = (label) => {
        control.accessibilityLabel = label;
    };
    control.setAccessibilityHelp = (help) => {
        control.accessibilityHelp = help;
    };

    Object.defineProperty(control, "validateEditing", {
        get: () => {
            control.committed += 1;

            return true;
        }
    });

    return control;
}

function makeField(rect) {
    return commitCounter({
        kind: "field",
        rect,
        stringValue: "",
        committed: 0
    });
}

function makeCombo(rect) {
    const combo = commitCounter({
        kind: "combo",
        rect,
        items: [],
        stringValue: "",
        committed: 0
    });

    combo.addItemsWithObjectValues = (values) => {
        combo.items.push(...values.boxed);
    };
    combo.setAccessibilityLabel = (label) => {
        combo.accessibilityLabel = label;
    };

    return combo;
}

function makePopup(rect, pullsDown) {
    const items = [];
    const popup = commitCounter({
        kind: "popup",
        rect,
        items,
        pullsDown,
        selected: null,
        committed: 0
    });

    popup.addItemWithTitle = (title) => items.push({ title, image: null });
    popup.selectItemAtIndex = (index) => { popup.selected = items[index]?.title; };
    Object.defineProperty(popup, "indexOfSelectedItem", { get: () => items.findIndex((item) => item.title === popup.selected) });
    popup.selectItemWithTitle = (title) => {
        popup.selected = title;
    };

    Object.defineProperty(popup, "selectedItem", { get: () => items.find((item) => item.title === popup.selected) });
    Object.defineProperty(popup, "lastItem", { get: () => items.at(-1) });
    Object.defineProperty(popup, "titleOfSelectedItem", {
        get: () => popup.selected
    });

    return popup;
}

function makeAlert(state) {
    const alert = {
        kind: "alert",
        window: { contentView: {}, focusChanges: [], makeFirstResponder(control) { this.focusChanges.push(control); } },
        layoutPasses: 0,
        buttons: [],
        accessoryView: null,
        messageText: "",
        informativeText: ""
    };

    alert.buttonControls = [];
    alert.addButtonWithTitle = (title) => {
        const control = { title, enabled: true };
        alert.buttons.push(title);
        alert.buttonControls.push(control);
        return control;
    };
    Object.defineProperty(alert, "layout", { get: () => { alert.layoutPasses += 1; return undefined; } });
    Object.defineProperty(alert, "runModal", {
        get: () => {
            state.alerts.push(alert);
            // Where a person would be typing: the controls exist and nothing
            // has been read back yet.
            state.duringModal(alert);

            return state.responses.length > 0 ? state.responses.shift() : 1000;
        }
    });

    return alert;
}

module.exports = { makeView, makeField, makeCombo, makePopup, makeAlert };
