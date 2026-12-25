"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");
const { collectDialogSettings } = require("../../../src/finder/quick-action/dialogs.js");
const { chooseRequired } = require("../../../src/finder/quick-action/prompts.js");
const { PAPER_SIZE } = require("../../../src/finder/quick-action/settings-model.js");
const { createFakeApp } = require("../ports/fake-app.cjs");

test("chooseRequired returns the value behind the chosen label", () => {
    // The label is what a person reads; the value is what the pipeline keys
    // on, and the two are deliberately not the same word.
    const app = createFakeApp();

    app.nextChoice = ["US Letter"];
    assert.equal(chooseRequired(app, PAPER_SIZE, "A4"), "Letter");
    assert.deepEqual(app.listPrompts[0].options, ["A4", "US Letter", "A3", "A5", "Legal", "Custom"]);
    assert.deepEqual(app.listPrompts[0].settings.defaultItems, ["A4"]);
});

test("chooseRequired rejects a label it did not offer", () => {
    const app = createFakeApp();

    app.nextChoice = ["Tabloid"];
    assert.throws(() => chooseRequired(app, PAPER_SIZE, "A4"), /Unrecognized choice: Tabloid/u);
});

test("chooseRequired treats a dismissed list as cancellation", () => {
    const app = createFakeApp();

    app.nextChoice = false;
    assert.throws(() => chooseRequired(app, PAPER_SIZE, "A4"), /Stopped\./u);
});

test("collectDialogSettings asks for every setting", () => {
    const app = createFakeApp();

    // Valid for both prompts: ppi accepts 72–1,017, quality accepts 1–100.
    app.nextAnswer = "92";
    const settings = collectDialogSettings(app);

    assert.deepEqual(Object.keys(settings).sort(), ["background", "imageMetadata", "marginPercent", "mode", "orientation", "paperSize", "quality", "resolutionLimit"]);
    const margin = app.listPrompts.find(({ settings: prompt }) => /Minimum margin/u.test(prompt.withPrompt));
    assert.deepEqual(margin.options, ["0% (None)", "5%"]);
    const [hint, question] = margin.settings.withPrompt.split("\n");
    assert.match(hint, /shorter side/u);
    assert.equal(question, "Minimum margin:");
});

test("collectDialogSettings asks for dimensions and physical resolution when the chosen options require them", () => {
    const app = createFakeApp();
    const { chooseFromList } = app;
    app.chooseFromList = (options, settings) => {
        const choice = options.find((option) => option === "Custom" || option === "Actual size") ?? options[0];
        app.nextChoice = [choice];
        return chooseFromList(options, settings);
    };
    app.nextAnswer = ["300", "82", "127.125", "200", "600"];

    const settings = collectDialogSettings(app, undefined, { destinationReview: true });
    assert.equal(settings.paperSize, "Custom");
    assert.equal(settings.fitMode, "actual-size");
    assert.equal(settings.customWidthMicrometres, 127125);
    assert.equal(settings.customHeightMicrometres, 200000);
    assert.equal(settings.physicalPpi, 600);
});

test("every prompt actually asks something", () => {
    // An empty prompt is a real defect: the dialog still appears, with no
    // indication of what is being chosen.
    const app = createFakeApp();

    app.nextAnswer = "92";
    collectDialogSettings(app);

    for (const prompt of app.listPrompts) {
        assert.ok(prompt.settings.withPrompt.length > 0, "list prompt has text");
        assert.ok(prompt.options.every((option) => option.length > 0));
    }

    for (const dialog of app.dialogs.filter((entry) => entry.options.defaultAnswer)) {
        assert.ok(dialog.message.length > 0, "input dialog has text");
        assert.ok(dialog.options.defaultAnswer.length > 0);
    }
});

test("the prompts name what they are asking about", () => {
    const app = createFakeApp();

    app.nextAnswer = "92";
    collectDialogSettings(app);

    const asked = [
        ...app.listPrompts.map((prompt) => prompt.settings.withPrompt),
        ...app.dialogs.map((dialog) => dialog.message)
    ].join("\n");

    for (const subject of [
        /paper size/iu,
        /orientation/iu,
        /Maximum resolution/u,
        /quality/iu,
        /PDF files:/u,
        /background/iu
    ]) {
        assert.match(asked, subject);
    }

    // A rejected answer must not be the first time the range is mentioned.
    assert.match(asked, /72–1,017/u);
    assert.match(asked, /1–100/u);
});

test("list prompts identify the app and offer its options", () => {
    // Six anonymous prompts in a row was the reported problem; the title is
    // what fixed it, so it is asserted rather than assumed.
    const app = createFakeApp();

    app.nextChoice = ["A4"];
    chooseRequired(app, PAPER_SIZE, "A4");

    const [prompt] = app.listPrompts;

    assert.equal(prompt.settings.withTitle, "Image Files to PDF");
    assert.equal(prompt.settings.withPrompt, "Paper size:");
    assert.deepEqual(prompt.settings.defaultItems, ["A4"]);
});

test("production settings continue to destination review before asking for consent", () => {
    const app = createFakeApp();
    app.nextAnswer = "92";
    const settings = collectDialogSettings(app, undefined, { destinationReview: true });
    assert.equal(settings.imageMetadata, "preserve");
    assert.ok(app.dialogs.every(({ options }) => !options.buttons.includes("Create")));
});
