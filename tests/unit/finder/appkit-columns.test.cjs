"use strict";
const { inspectModule } = require("../ports/inspect-module.cjs");

const assert = require("node:assert/strict");
const test = require("node:test");
const { buildForm } = require("../../../src/finder/quick-action/appkit.js");
const { FORM_WIDTH } = inspectModule(require.resolve("../../../src/finder/quick-action/appkit.js"), ["FORM_WIDTH"]);
const { WIDGETS } = require("../../../src/finder/quick-action/appkit.js");
const { formSpec } = require("../../../src/finder/quick-action/settings-model.js");
const { createFakeObjC } = require("../ports/fake-objc.cjs");

function build(spec = formSpec()) {
    const bridge = createFakeObjC();

    return { bridge, spec, ...buildForm(bridge, spec, WIDGETS) };
}

function columnsOf(view) {
    const editable = view.subviews.filter((child) => child.kind === "popup"
        || child.kind === "combo"
        || (child.kind === "field" && child.editable !== false));
    const [first] = editable;

    return {
        editable,
        first,
        labels: view.subviews.filter((child) => child.editable === false
            && child.rect.left < first.rect.left),
        hints: view.subviews.filter((child) => child.editable === false
            && child.rect.left > first.rect.left)
    };
}

test("labels end before the controls begin", () => {
    const { spec, view } = build();
    const { labels, first } = columnsOf(view);

    assert.equal(labels.length, spec.rows.length);

    for (const label of labels) {
        assert.ok(
            label.rect.left + label.rect.width <= first.rect.left,
            `${label.stringValue} runs into its control`
        );
    }
});

test("a hint sits past the control it belongs to, whatever its width", () => {
    // Two rows are typed into now and they are not the same width, so a hint
    // placed a fixed distance along would sit on top of one of them.
    const { view, controls, spec } = build();
    const { hints } = columnsOf(view);

    assert.equal(hints.length, 6, "the color and the five numbers");

    for (const row of spec.rows.filter((candidate) => candidate.hint && candidate.kind !== "choice")) {
        const control = controls[row.key];
        const hint = hints.find((candidate) => candidate.stringValue === row.hint);

        assert.ok(hint, `${row.key} has no hint on the form`);
        assert.ok(
            hint.rect.left >= control.rect.left + control.rect.width,
            `${row.key}: the hint overlaps the control it describes`
        );
        assert.ok(
            hint.rect.left + hint.rect.width <= FORM_WIDTH,
            `${row.key}: the hint runs off the form`
        );
    }
});

test("no control runs off the edge of the form", () => {
    const { view } = build();

    for (const control of columnsOf(view).editable) {
        assert.ok(control.rect.left + control.rect.width <= FORM_WIDTH);
    }
});

test("a row named in the problems is marked, and the others are not", () => {
    // Reading which field is wrong and seeing it should not be different jobs.
    const spec = formSpec(
        { ...require("../../../src/finder/quick-action/settings-model.js").defaultAnswers(), resolutionLimit: "nope" },
        [{ key: "resolutionLimit", message: "Resolution: enter a whole number from 72 to 1017." }]
    );
    const bridge = createFakeObjC();
    const { controls, view } = buildForm(bridge, spec, WIDGETS);

    const tint = view.subviews.find((child) => child.identifier === "InvalidSettingFill");
    assert.equal(tint.relativeTo, controls.resolutionLimit);
    assert.equal(tint.fillColor.name, "systemRed");
    assert.ok(
        tint.fillColor.alpha < 0.5,
        "a tint, not a fill: the value must stay readable"
    );

    for (const key of ["quality", "paperSize", "background"]) {
        assert.notEqual(
            controls[key].wantsLayer,
            true,
            `${key} is not in the problem list and must not be marked`
        );
    }
});

test("the rule a value breaks is marked along with the value", () => {
    const spec = formSpec(
        { ...require("../../../src/finder/quick-action/settings-model.js").defaultAnswers(), quality: "500" },
        [{ key: "quality", message: "JPEG quality: enter a whole number from 1 to 100." }]
    );
    const bridge = createFakeObjC();
    const { view } = buildForm(bridge, spec, WIDGETS);
    const hints = view.subviews.filter((child) => child.editable === false
        && String(child.stringValue).includes("–"));
    const qualityHint = hints.find((hint) => hint.stringValue.includes("JPEG re-encoding"));
    const dpiHint = hints.find((hint) => hint.stringValue.includes("ppi"));

    assert.equal(qualityHint.textColor.name, "systemRed");
    assert.equal(dpiHint.textColor.name, "secondaryLabel", "the valid rule stays quiet");
});

test("a choice row can be marked too, not only a typed one", () => {
    // Rare, but reachable: an answer that is not one of the options at all.
    const { defaultAnswers } = require("../../../src/finder/quick-action/settings-model.js");
    const spec = formSpec(
        { ...defaultAnswers(), paperSize: "Tabloid" },
        [{ key: "paperSize", message: 'Paper size: "Tabloid" is not one of the choices.' }]
    );
    const { controls, view } = buildForm(createFakeObjC(), spec, WIDGETS);

    const tint = view.subviews.find((child) => child.identifier === "InvalidSettingFill");
    assert.equal(tint.relativeTo, controls.paperSize);
    assert.equal(tint.fillColor.name, "systemRed");
});

test("a hint is centered against the field it describes", () => {
    // Off-center by a few points reads as a misalignment rather than as a
    // caption, and the sign of the offset decides whether it sits above or
    // below the value it qualifies.
    const { view, controls } = buildForm(createFakeObjC(), formSpec(), WIDGETS);
    const hints = view.subviews.filter((child) => child.editable === false
        && String(child.stringValue).includes("ppi"));
    const [hint] = hints;
    const field = controls.resolutionLimit;

    const centerOf = (rect) => rect.bottom + (rect.height / 2);

    assert.equal(centerOf(hint.rect), centerOf(field.rect));
    assert.ok(hint.rect.height < field.rect.height, "the hint is the smaller of the two");
});
