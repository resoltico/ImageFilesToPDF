"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");
const { CONTROLS,
    PAPER_SIZE,
    BACKGROUND,
    labelsOf,
    labelOfValue,
    valueOfLabel
} = require("../../../src/finder/quick-action/settings-model.js");
const { orientation: ORIENTATION, mode: OUTPUT_MODE, resolutionLimit: RESOLUTION, quality: QUALITY } = CONTROLS;
const { normalizeSettings } = require("../../../src/core/settings.js");

const LISTS = [PAPER_SIZE, ORIENTATION, OUTPUT_MODE, BACKGROUND];

test("every prompt asks about its subject in plain words", () => {
    assert.equal(PAPER_SIZE.prompt, "Paper size:");
    assert.equal(ORIENTATION.prompt, "Orientation:");
    assert.equal(OUTPUT_MODE.prompt, "PDF files:");
    assert.equal(BACKGROUND.prompt, "Page background:");
});

test("no prompt restates the options listed beneath it", () => {
    // The mode prompt used to spell out both options in a 74-character
    // question, directly above the two options themselves.
    for (const control of LISTS) {
        for (const label of labelsOf(control)) {
            assert.ok(
                !control.prompt.includes(label),
                `${control.prompt} repeats ${label}`
            );
        }

        assert.match(control.prompt, /[:?]$/u, "a prompt asks a question");
    }
});

test("the numeric prompts state the range they will accept", () => {
    // Otherwise a rejection is the first time anyone learns it.
    assert.match(RESOLUTION.prompt, /\(72–1,017 ppi\)/u);
    assert.match(QUALITY.prompt, /\(1–100/u);
    assert.match(QUALITY.hint, /JPEG re-encoding only/u);
});

test("the stated range is the range that is actually enforced", () => {
    for (const control of [RESOLUTION, QUALITY]) {
        const bounds = control.prompt.match(/[0-9][0-9,]*/gu).map((text) => Number(text.replaceAll(",", "")));
        assert.deepEqual(bounds, [control.minimum, control.maximum]);
    }
});

test("the default answer is within the range it offers", () => {
    for (const control of [RESOLUTION, QUALITY]) {
        const value = Number(control.defaultAnswer);

        assert.ok(value >= control.minimum && value <= control.maximum);
    }
});

test("Letter is labeled the way macOS labels it", () => {
    // "Letter" alone is an English word rather than an obviously named paper
    // size; macOS itself says "US Letter".
    assert.deepEqual(labelsOf(PAPER_SIZE), ["A4", "US Letter", "A3", "A5", "Legal", "Custom"]);
    assert.equal(valueOfLabel(PAPER_SIZE, "US Letter"), "Letter");
});

test("every background is labeled the same way: a name and its hex", () => {
    // A bare word beside a bare hex code is the inconsistency this replaced.
    assert.deepEqual(labelsOf(BACKGROUND), [
        "White (#FFFFFF)",
        "Black (#000000)",
        "Purple (#8E79E0)",
        "Dark blue (#204486)"
    ]);

    for (const label of labelsOf(BACKGROUND)) {
        assert.match(label, /^[A-Z][a-z ]+ \(#[0-9A-F]{6}\)$/u, label);
    }
});

test("each background label carries the value it selects", () => {
    // The hex a person reads is the hex the pipeline uses, so a label cannot
    // drift from the color it actually produces.
    for (const { label, value } of BACKGROUND.choices) {
        assert.ok(label.includes(value), `${label  } should contain ${  value}`);
        assert.equal(valueOfLabel(BACKGROUND, label), value);
    }
});

test("the common case is offered first", () => {
    assert.equal(labelOfValue(OUTPUT_MODE, OUTPUT_MODE.defaultValue), "One PDF — one image per page");
    assert.equal(labelOfValue(PAPER_SIZE, PAPER_SIZE.defaultValue), "A4");
    assert.equal(labelOfValue(ORIENTATION, ORIENTATION.defaultValue), "Portrait");
    assert.equal(labelOfValue(BACKGROUND, BACKGROUND.defaultValue), "White (#FFFFFF)");
});

test("an unknown label is refused rather than passed through", () => {
    assert.throws(() => valueOfLabel(PAPER_SIZE, "Tabloid"), /Unrecognized choice/u);
    assert.throws(() => valueOfLabel(BACKGROUND, "#000000"), /Unrecognized choice/u);
});

const BASELINE = {
    paperSize: "A4",
    orientation: "Portrait", marginPercent: "0",
    resolutionLimit: Number(RESOLUTION.defaultAnswer),
    quality: Number(QUALITY.defaultAnswer),
    mode: "combined", imageMetadata: "preserve",
    background: "#FFFFFF"
};

test("every offered value is one the validator accepts", () => {
    // A label that maps to a value settings would reject is a dialog that
    // cannot be answered correctly. Every option of every control is varied
    // in turn: checking only the first of each would leave Landscape and
    // three of the four backgrounds unproven.
    const controls = [
        ["paperSize", PAPER_SIZE],
        ["orientation", ORIENTATION],
        ["mode", OUTPUT_MODE],
        ["background", BACKGROUND]
    ];

    for (const [field, control] of controls) {
        for (const { label, value } of control.choices) {
            assert.doesNotThrow(
                () => normalizeSettings({ ...BASELINE, [field]: value, ...(value === "Custom" ? { customWidthMicrometres: 100000, customHeightMicrometres: 150000 } : {}) }),
                `${label} selects ${field}=${JSON.stringify(value)}, which the `
                + "validator refuses"
            );
        }
    }
});
