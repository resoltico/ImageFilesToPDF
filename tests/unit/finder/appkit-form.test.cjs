"use strict";
const { inspectModule } = require("../ports/inspect-module.cjs");

const assert = require("node:assert/strict");
const test = require("node:test");
const { buildForm } = require("../../../src/finder/quick-action/appkit.js");
const {
    FORM_WIDTH,
    ROW_HEIGHT,
    NUMBER_WIDTH,
    COLOR_WIDTH,
    PADDING
} = inspectModule(require.resolve("../../../src/finder/quick-action/appkit.js"), ["FORM_WIDTH", "ROW_HEIGHT", "NUMBER_WIDTH", "COLOR_WIDTH", "PADDING"]);
const { WIDGETS } = require("../../../src/finder/quick-action/appkit.js");
const { formSpec, defaultAnswers } = require("../../../src/finder/quick-action/settings-model.js");
const { createFakeObjC } = require("../ports/fake-objc.cjs");

function build(spec = formSpec()) {
    const bridge = createFakeObjC();

    return { bridge, spec, ...buildForm(bridge, spec, WIDGETS) };
}

test("every row becomes a label, a control, and a hint where it has one", () => {
    const { spec, view, controls } = build();
    const withHints = spec.rows.filter((row) => row.hint && row.kind !== "choice").length;

    assert.equal(view.subviews.length, spec.rows.length * 2 + withHints + 1);
    assert.equal(Object.keys(controls).length, spec.rows.length);
    assert.equal(withHints, 6, "every row that is typed into states its rule");

    for (const row of spec.rows) {
        assert.ok(controls[row.key], `${row.key} has no control`);
    }
});

test("rows read top to bottom, which is upside down in AppKit", () => {
    // AppKit's origin is the bottom left, so the first row needs the highest
    // y. Laid out naively the form reads in reverse.
    const { spec, controls } = build();
    const tops = spec.rows.map((row) => controls[row.key].rect.bottom);

    for (let index = 1; index < tops.length; index += 1) {
        assert.ok(
            tops[index] < tops[index - 1],
            `row ${index} must sit below row ${index - 1}`
        );
    }

    assert.equal(tops[0], PADDING + (spec.rows.length - 1) * ROW_HEIGHT);
    assert.equal(
        tops.at(-1),
        PADDING,
        "the last row is inset, not flush against the buttons below"
    );
});

test("a choice row offers every option, in order", () => {
    const { controls } = build();
    const { paperSize, marginPercent } = controls;

    assert.equal(paperSize.kind, "popup");
    assert.deepEqual(paperSize.items.map((item) => item.title), ["A4", "US Letter", "A3", "A5", "Legal", "Custom"]);
    assert.deepEqual(marginPercent.items.map((item) => item.title), ["0% (None)", "5%"]);
    assert.match(marginPercent.accessibilityHelp, /shorter side/u);
});

test("the background is a control that is a list and a field at once", () => {
    // A popup could offer the four presets and nothing else; a plain field
    // could take any color and offer nothing. The row has to do both, in one
    // control, or the form grows a second one to keep in step with the first.
    const { controls } = build();
    const { background } = controls;

    assert.equal(background.kind, "combo");
    assert.deepEqual(
        background.items,
        ["White (#FFFFFF)", "Black (#000000)", "Purple (#8E79E0)", "Dark blue (#204486)"],
        "the presets as the colors they are"
    );
    assert.equal(
        background.stringValue,
        "#FFFFFF",
        "and the field showing a value, which is what makes it look like one"
    );
    assert.equal(background.editable, true, "and it can be typed into");
    assert.equal(background.completes, false, "without finishing the word for you");
    assert.equal(background.rect.width, COLOR_WIDTH, "as wide as a color needs");
    assert.equal(background.accessibilityLabel, "Page background:");
});

test("choice menu captions need no images", () => {
    const { controls } = build();

    for (const item of controls.paperSize.items) {
        assert.equal(item.image, null, `${item.title} needs no image`);
    }
});

test("a number row becomes a narrow editable field holding its value", () => {
    // Only as wide as four digits need; the rest of the column is the hint.
    const { controls } = build(formSpec({ ...defaultAnswers(), resolutionLimit: "150" }));

    assert.equal(controls.resolutionLimit.kind, "field");
    assert.equal(controls.resolutionLimit.stringValue, "150");
    assert.equal(controls.resolutionLimit.rect.width, NUMBER_WIDTH);
    assert.ok(NUMBER_WIDTH < FORM_WIDTH / 2, "a number needs no half the form");
});

test("each numeric field is told the bounds it accepts", () => {
    const { view } = build();
    const hints = view.subviews
        .filter((child) => child.editable === false)
        .map((child) => child.stringValue);

    assert.ok(hints.includes("72–1,017 ppi"), hints.join(" | "));
    assert.ok(hints.includes("1–100, JPEG re-encoding only"), hints.join(" | "));
});

test("the form is as tall as it has rows, plus its margins", () => {
    const { spec, view } = build();

    assert.equal(
        view.rect.height,
        spec.rows.length * ROW_HEIGHT + PADDING * 2 + 98
    );
    assert.equal(view.rect.width, FORM_WIDTH);
});

test("a color that could not be read is marked, keeping what was typed", () => {
    // The raw text stays in the control rather than being replaced by a
    // preset, so correcting it is a correction and not a retype.
    const spec = formSpec(
        { ...defaultAnswers(), background: "c7dae" },
        [{ key: "background", message: "Page background must be six hex digits." }]
    );
    const { controls } = build(spec);

    assert.equal(controls.background.stringValue, "c7dae", "what was typed");
    const tint = controls.background.superview.subviews.find((child) => child.identifier === "InvalidSettingFill");
    assert.equal(tint.relativeTo, controls.background);
    assert.equal(tint.fillColor.name, "systemRed");
});
