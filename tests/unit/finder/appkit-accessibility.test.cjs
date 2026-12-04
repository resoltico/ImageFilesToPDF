"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");
const { formSpec, defaultAnswers } = require("../../../src/finder/quick-action/settings-model.js");
const { buildForm, settingsModal } = require("../../../src/finder/quick-action/appkit.js");
const { WIDGETS } = require("../../../src/finder/quick-action/appkit.js");
const { createFakeObjC } = require("../ports/fake-objc.cjs");

test("every input has a meaningful accessible name and its applicable choices or rule", () => {
    const spec = formSpec();
    const { controls } = buildForm(createFakeObjC(), spec, WIDGETS);

    for (const row of spec.rows) {
        assert.equal(controls[row.key].accessibilityLabel, row.label);
        assert.equal(controls[row.key].accessibilityHelp,
            row.hint ?? row.options.map((option) => option.label).join("; "));
    }
    assert.match(controls.mode.accessibilityHelp, /one image per page/u);
});

test("invalid inputs expose their state without dropping their correction guidance", () => {
    const spec = formSpec(defaultAnswers(), [{ key: "resolutionLimit", message: "Bad ppi" }]);
    const { controls } = buildForm(createFakeObjC(), spec, WIDGETS);

    assert.equal(controls.resolutionLimit.accessibilityHelp,
        "Invalid value. Correct this setting. 72–1,017 ppi");
    assert.ok(!controls.quality.accessibilityHelp.includes("Invalid"));
});

test("the reused form refreshes tint and accessibility while editing and focuses on submit only", () => {
    const modal = settingsModal(createFakeObjC(), formSpec());
    const { built: { view, controls }, alert: { window } } = modal;
    const problem = { field: "quality", message: "JPEG quality must be a whole number from 1 to 100." };
    const overlays = () => view.subviews.filter((child) => child.identifier === "InvalidSettingFill");
    const hint = view.subviews.find((child) => child.stringValue === "1–100, JPEG re-encoding only");
    modal.showProblems([problem]);
    assert.equal(overlays().length, 1);
    assert.equal(hint.textColor.name, "systemRed");
    assert.match(controls.quality.accessibilityHelp, /must be a whole number/u);
    assert.deepEqual(window.focusChanges, []);
    let announcements = 0;
    const { setAccessibilityHelp } = controls.quality;
    controls.quality.setAccessibilityHelp = (help) => { announcements += 1; setAccessibilityHelp(help); };
    modal.showProblems([{ key: "quality", message: problem.message }], true);
    assert.deepEqual(overlays().map(({ relativeTo }) => relativeTo), [controls.quality]);
    assert.equal(window.initialFirstResponder, controls.quality);
    assert.equal(announcements, 0, "unchanged errors do not repeat accessibility announcements");
    modal.showProblems([{ ...problem, message: "Correct the JPEG quality." }]);
    assert.equal(overlays().length, 1, "an updated issue keeps the existing highlight");
    assert.match(controls.quality.accessibilityHelp, /Correct the JPEG quality/u);
    modal.showProblems();
    assert.deepEqual(overlays(), []);
    assert.equal(hint.textColor.name, "secondaryLabel");
    assert.equal(controls.quality.accessibilityHelp, hint.stringValue);
    assert.deepEqual(window.focusChanges, [controls.quality]);
});
