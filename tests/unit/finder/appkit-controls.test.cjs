"use strict";

/*
 * What the settings form reads back from its controls, and the action that
 * swaps the explanation when the mode pop-up changes.
 */

const assert = require("node:assert/strict");
const test = require("node:test");
const { inspectModule } = require("../ports/inspect-module.cjs");
const { createFakeObjC } = require("../ports/fake-objc.cjs");

const { readControls, modeController } = inspectModule(require.resolve("../../../src/finder/quick-action/appkit.js"), ["readControls", "modeController"]);
const { buildForm, presentForm, settingsModal, WIDGETS } = require("../../../src/finder/quick-action/appkit.js");
const { formSpec } = require("../../../src/finder/quick-action/settings-model.js");

const ROWS = [
    { key: "mode", kind: "choice", options: [{ value: "single" }, { value: "joined" }] },
    { key: "background", kind: "color", options: [{ label: "White", value: "#FFFFFF" }] },
    { key: "quality", kind: "number" }
];

function control(stringValue, indexOfSelectedItem = -1) {
    const validated = { count: 0 };
    const value = { stringValue, indexOfSelectedItem, validated };
    Object.defineProperty(value, "validateEditing", { get() { validated.count += 1; return undefined; } });
    return value;
}

test("choices are read by index, typed values as typed, and a picked color as its value", () => {
    const bridge = { objc: { unwrap: (value) => value } };
    const read = (background) => readControls(bridge, { rows: ROWS }, { mode: control("", 1), background, quality: control("80") });
    const picked = control("White", 0);
    assert.deepEqual(read(picked), { mode: "joined", background: "#FFFFFF", quality: "80" });
    assert.equal(picked.validated.count, 1, "a field still being edited is committed first");
    // A preset picked and then typed over is what was typed.
    assert.deepEqual(read(control("#123456", 0)).background, "#123456");
    assert.deepEqual(read(control("#ABCDEF")).background, "#ABCDEF");
});

test("changing the mode shows that mode's explanation", () => {
    const { ns, objc, state } = createFakeObjC();
    const documentView = { kind: "text", string: "" };
    const built = { details: { documentView }, controls: { mode: {} } };
    const spec = { summaryDetails: { single: "One PDF per image.", joined: "One PDF for all." } };
    const controller = modeController({ ns, objc }, built, spec);
    assert.equal(built.controls.mode.target, controller);
    assert.equal(built.controls.mode.action, ns.NSSelectorFromString("modeChanged:"));
    controller.modeChanged({ selectedItem: { representedObject: "joined" } });
    assert.equal(documentView.string, "One PDF for all.");
    // The class is registered once and reused.
    const again = modeController({ ns, objc }, { details: { documentView }, controls: { mode: {} } }, spec);
    again.modeChanged({ selectedItem: { representedObject: "single" } });
    assert.equal(documentView.string, "One PDF per image.");
    assert.equal(state.registrations.length, 1);
    const [registered] = state.registrations;
    assert.match(registered.name, /^ImageFilesToPDF/u);
    assert.equal(registered.superclass, "NSViewController");
    assert.deepEqual(registered.methods["modeChanged:"].types, ["void", ["id"]]);
    assert.deepEqual(registered.methods["choiceChanged:"].types, ["void", ["id"]]);
    assert.deepEqual(registered.methods["control:textView:doCommandBySelector:"].types, ["BOOL", ["id", "id", "SEL"]]);
});

test("the live modal reads the field editor without committing and routes only Return to the primary button", () => {
    const observed = [];
    const submitted = [];
    const spec = formSpec();
    const scenario = {};
    const bridge = createFakeObjC({ duringModal() {
        const { controller, controls } = scenario.modal.built;
        const { quality, background, orientation } = controls;
        for (const typed of [quality, background, controls.resolutionLimit]) { assert.equal(typed.delegate, controller); }
        for (const { key } of spec.rows.filter(({ kind }) => kind === "choice")) {
            assert.equal(controls[key].target, controller);
            assert.equal(controls[key].action, "sel:choiceChanged:");
        }
        quality.currentEditor = { string: "77" };
        scenario.post("text", quality);
        assert.equal(quality.committed, 0);
        quality.currentEditor = { isNil: () => true, string: "should not be read" };
        background.stringValue = "#123456";
        scenario.post("color", background);
        orientation.selectItemAtIndex(1);
        controller.choiceChanged();
        assert.deepEqual(observed.map(({ quality: readQuality, background: color, orientation: paper }) => [readQuality, color, paper]),
            [["77", "#FFFFFF", "Portrait"], ["82", "#123456", "Portrait"], ["82", "#123456", "Landscape"]]);
        const command = controller["control:textView:doCommandBySelector"];
        assert.equal(command.call(controller, quality, {}, "insertTab:"), false);
        assert.equal(command.call(controller, quality, { hasMarkedText: true }, "insertNewline:"), false);
        assert.equal(command.call(controller, quality, { hasMarkedText: false }, "insertNewline:"), true);
        assert.deepEqual(submitted, [quality]);
    } });
    const { ns, state } = bridge;
    scenario.post = (name, object) => state.observers.filter((token) => token.name === name && token.object === object)
        .forEach((token) => token.callback());
    ns.NSNotificationCenter.defaultCenter.postNotificationNameObject = scenario.post;
    ns.NSStringFromSelector = (selector) => selector;
    ns.NSControlTextDidChangeNotification = "text";
    ns.NSComboBoxSelectionDidChangeNotification = "color";
    const modal = settingsModal(bridge, spec);
    scenario.modal = modal;
    modal.alert.buttons.objectAtIndex = (index) => {
        assert.equal(index, 0);
        return { kind: "button", performClick: (sender) => submitted.push(sender) };
    };
    assert.equal(modal.run((answers) => observed.push(answers)), 1000);
    assert.deepEqual(state.observers, []);
    assert.deepEqual(state.blocks, [["void", ["id"]], ["void", ["id"]]]);
    assert.deepEqual(state.removedObservers.map(({ name }) => name).sort(),
        ["ImageFilesToPDFChoiceChanged", "NSWindowDidUpdateNotification", "color", "text", "text", "text", "text", "text", "text"]);
});

test("the explanation sits above the rows, and fills the view to its top", () => {
    const { ns, objc } = createFakeObjC();
    const placed = [];
    const widgets = { ...WIDGETS, makeDetails(...args) { placed.push(args[2]); return WIDGETS.makeDetails(...args); } };
    const built = buildForm({ ns, objc }, formSpec(), widgets);
    const [rect] = placed;
    const rowsTop = Math.max(...Object.values(built.controls).map(({ rect: row }) => row.bottom + row.height));
    assert.ok(rect.bottom > rowsTop, "above the last row");
    assert.equal(rect.left, 0);
    assert.equal(built.view.rect.height, rect.bottom + rect.height);
});

test("with nothing to correct, the first number field takes the focus", () => {
    const bridge = createFakeObjC({ responses: [1001] });
    const spec = formSpec();
    presentForm(bridge, spec);
    const [alert] = bridge.state.alerts;
    const firstNumber = spec.rows.find((row) => row.kind === "number");
    assert.equal(alert.window.initialFirstResponder.stringValue, String(firstNumber.value));
    assert.notEqual(spec.rows[0].kind, "number", "the focus is not merely the first row");
});

test("a setting to correct takes the focus", () => {
    const { defaultAnswers } = require("../../../src/finder/quick-action/settings-model.js");
    const bridge = createFakeObjC({ responses: [1001] });
    presentForm(bridge, formSpec({ ...defaultAnswers(), quality: "500" }, [{ key: "quality", message: "JPEG quality is invalid" }]));
    assert.equal(bridge.state.alerts[0].window.initialFirstResponder.stringValue, "500");
});

test("the inline filename control can be shown and hidden without losing its editable value", () => {
    const { ns, objc } = createFakeObjC();
    const spec = formSpec();
    spec.rows.push({ key: "filename", kind: "text", value: "Exact.PDF", label: "PDF filename", hint: "Include .pdf." });
    const modal = settingsModal({ ns, objc }, spec);
    assert.ok(modal.built.view.subviews.includes(modal.built.controls.filename));
    assert.equal(modal.answers().filename, "Exact.PDF");
    modal.setRowVisible("filename", false);
    assert.equal(modal.built.controls.filename.hidden, true);
    modal.setRowVisible("filename", true);
    assert.equal(modal.built.controls.filename.hidden, false);
    assert.equal(modal.answers().filename, "Exact.PDF");
});

test("the destination row configures its button and activation leaves draft values untouched", () => {
    const scenario = {};
    const closedWith = [];
    const bridge = createFakeObjC({ duringModal() {
        const { controller, controls } = scenario.modal.built;
        const { destination } = controls;
        assert.ok(scenario.modal.built.view.subviews.includes(destination));
        assert.equal(destination.target, controller);
        assert.equal(destination.action, "sel:activateRow:");
        assert.equal(destination.title, "Beside Sources…");
        assert.equal(destination.tag, 1002);
        assert.equal(destination.bezelStyle, 1);
        assert.equal(destination.accessibilityLabel, "Destination:");
        assert.equal(destination.accessibilityHelp, "Choose where to save the PDF.");
        assert.deepEqual(destination.rect, { left: 150, bottom: 6, width: 320, height: 24 });
        controller.activateRow(destination);
    } });
    bridge.ns.NSApplication.sharedApplication.stopModalWithCode = (code) => closedWith.push(code);
    const spec = formSpec();
    spec.rows.push({ key: "destination", kind: "action", label: "Destination:", value: "Beside Sources…",
        response: 1002, hint: "Choose where to save the PDF." });
    scenario.modal = settingsModal(bridge, spec);
    scenario.modal.alert.buttons.objectAtIndex = () => scenario.modal.alert.buttonControls[0];
    scenario.modal.run(() => assert.fail("Selecting a destination is a separate action."));
    assert.deepEqual(closedWith, [1002]);
    assert.deepEqual(Object.keys(scenario.modal.answers()), spec.rows.slice(0, -1).map(({ key }) => key));
    assert.deepEqual(bridge.state.registrations[0].methods["activateRow:"].types, ["void", ["id"]]);
});
