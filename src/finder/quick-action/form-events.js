"use strict";

const FORM_ACTIONS_CLASS = "ImageFilesToPDFSettingsActions";
const CHOICE_CHANGED = "ImageFilesToPDFChoiceChanged";

function modeController(bridge, built, spec) {
    const { ns, objc } = bridge;
    let controllerClass = ns.NSClassFromString(FORM_ACTIONS_CLASS);
    if (!controllerClass || controllerClass.isNil()) {
        objc.registerSubclass({ name: FORM_ACTIONS_CLASS, superclass: "NSViewController", methods: {
            "modeChanged:": { types: ["void", ["id"]], implementation(sender) {
                const state = this.representedObject;
                const mode = sender.selectedItem.representedObject;
                state.objectForKey("details").string = state.objectForKey("texts").objectForKey(mode);
            } },
            "activateRow:": { types: ["void", ["id"]], implementation(sender) {
                ns.NSApplication.sharedApplication.stopModalWithCode(sender.tag);
            } },
            "choiceChanged:": { types: ["void", ["id"]], implementation() {
                ns.NSNotificationCenter.defaultCenter.postNotificationNameObject(CHOICE_CHANGED, this);
            } },
            "control:textView:doCommandBySelector:": { types: ["BOOL", ["id", "id", "SEL"]], implementation(control, editor, command) {
                if (objc.unwrap(ns.NSStringFromSelector(command)) !== "insertNewline:" || editor.hasMarkedText) { return false; }
                this.representedObject.objectForKey("primary").performClick(control);
                return true;
            } }
        } });
        controllerClass = ns.NSClassFromString(FORM_ACTIONS_CLASS);
    }
    const controller = controllerClass.alloc.init;
    controller.representedObject = ns({ details: built.details.documentView, texts: spec.summaryDetails });
    built.controls.mode.target = controller;
    built.controls.mode.action = ns.NSSelectorFromString("modeChanged:");
    return controller;
}

function readControls(bridge, spec, controls, commit = true) {
    const answers = {};

    for (const row of spec.rows.filter(({ kind }) => kind !== "action")) {
        const control = controls[row.key];

        if (row.kind === "choice") {
            answers[row.key] = row.options[Number(control.indexOfSelectedItem)].value;
        } else {
            if (commit) {
                // eslint-disable-next-line no-unused-expressions -- Native zero-argument methods are getter accesses in JXA.
                control.validateEditing;
            }

            const editor = commit ? null : control.currentEditor;
            const text = editor && !editor.isNil?.() ? editor.string : control.stringValue;
            answers[row.key] = String(bridge.objc.unwrap(text));
            if (row.kind === "color") {
                const option = row.options[Number(control.indexOfSelectedItem)];
                if (option && answers[row.key] === option.label) { answers[row.key] = option.value; }
            }
        }
    }

    return answers;
}
function runWithEdits(bridge, { spec, built, primary }, run, changed) {
    const { ns, objc } = bridge;
    const { controller, controls } = built;
    controller.representedObject = ns({ primary });
    const center = ns.NSNotificationCenter.defaultCenter;
    const callback = objc.block(["void", ["id"]], () => changed(readControls(bridge, spec, controls, false)));
    const tokens = [];
    const observe = (name, object) => tokens.push(center.addObserverForNameObjectQueueUsingBlock(name, object, ns(), callback));
    try {
        observe(CHOICE_CHANGED, controller);
        for (const { key, kind } of spec.rows) {
            const control = controls[key];
            if (kind === "choice") {
                control.target = controller;
                control.action = ns.NSSelectorFromString("choiceChanged:");
            } else if (kind === "action") {
                control.target = controller;
                control.action = ns.NSSelectorFromString("activateRow:");
            } else {
                control.delegate = controller;
                observe(ns.NSControlTextDidChangeNotification, control);
                if (kind === "color") { observe(ns.NSComboBoxSelectionDidChangeNotification, control); }
            }
        }
        return run();
    } finally { for (const token of tokens) { center.removeObserver(token); } }
}

module.exports = { modeController, readControls, runWithEdits };
