"use strict";
const { previewContext } = require("../ports/preview-context.cjs");

const assert = require("node:assert/strict");
const test = require("node:test");
const { promptInteger } = require("../../../src/finder/quick-action/prompts.js");
const { CONTROLS } = require("../../../src/finder/quick-action/settings-model.js");
const { resolutionLimit: RESOLUTION } = CONTROLS;
const { createFakeApp } = require("../ports/fake-app.cjs");

test("promptInteger accepts a value inside the range", () => {
    const app = createFakeApp();

    app.nextAnswer = " 300 ";
    assert.equal(promptInteger(app, RESOLUTION, "300"), 300);
    assert.match(app.dialogs[0].message, /Maximum resolution \(72–1,017 ppi\)/u);
});

test("promptInteger re-asks until the answer is valid", () => {
    const app = createFakeApp();
    const answers = ["abc", "5000", "-1", "600"];
    let index = 0;

    app.displayDialog = (message, options) => {
        app.dialogs.push({ message, options });

        // Only the prompt itself consumes an answer; the explanatory dialog
        // that follows a rejection has no input field.
        if (!options || options.defaultAnswer === undefined) {
            return { textReturned: "" };
        }

        assert.ok(index < answers.length, "the answer script was exhausted");
        const answer = answers[index];

        index += 1;

        return { textReturned: answer };
    };

    assert.equal(promptInteger(app, RESOLUTION, "300"), 600);
    // Each of the three rejections explains the problem in the next prompt.
    assert.equal(app.dialogs.filter((dialog) => /whole number/u.test(dialog.message)).length, 3);
});

test("promptInteger accepts the exact ends of the range", () => {
    // The bounds are inclusive; `>` or `<` instead of `>=` or `<=` would
    // reject the very values the prompt advertises.
    for (const answer of ["72", "1017"]) {
        const app = createFakeApp();

        app.nextAnswer = answer;
        assert.equal(promptInteger(app, RESOLUTION, "300"), Number(answer));
    }
});

test("promptInteger rejects a number with anything attached to it", () => {
    // Unanchored, "300abc" would parse as 300 and be silently accepted.
    const answers = ["300abc", "abc300", "3 0 0", "1e3", "300.5", "300"];
    const app = createFakeApp();
    let index = 0;

    app.displayDialog = (message, options) => {
        app.dialogs.push({ message, options });

        if (!options || options.defaultAnswer === undefined) {
            return { textReturned: "" };
        }

        assert.ok(index < answers.length, "the answer script was exhausted");
        const answer = answers[index];

        index += 1;

        return { textReturned: answer };
    };

    assert.equal(promptInteger(app, RESOLUTION, "300"), 300);
    assert.equal(
        app.dialogs.filter((dialog) => /whole number/u.test(dialog.message)).length,
        5,
        "each malformed answer must be rejected"
    );
});

test("the number prompt identifies the app and can be canceled", () => {
    const app = createFakeApp();

    app.nextAnswer = "300";
    promptInteger(app, RESOLUTION, "300");

    const [{ options }] = app.dialogs;

    assert.equal(options.withTitle, "Image Files to PDF");
    assert.deepEqual(options.buttons, ["Cancel", "OK"]);
    assert.equal(options.defaultButton, "OK");
    assert.equal(options.cancelButton, "Cancel");
    assert.equal(options.defaultAnswer, "300");
});

test("a number outside the range is refused, not accepted", () => {
    // Without the range check every parsed number would be taken, and the
    // prompt advertises a range it would then ignore.
    const answers = ["71", "1201", "300"];
    const app = createFakeApp();
    let index = 0;

    app.displayDialog = (message, options) => {
        app.dialogs.push({ message, options });

        if (!options || options.defaultAnswer === undefined) {
            return { textReturned: "" };
        }

        assert.ok(index < answers.length, "the answer script was exhausted");
        const answer = answers[index];

        index += 1;

        return { textReturned: answer };
    };

    assert.equal(promptInteger(app, RESOLUTION, "300"), 300);
    assert.equal(
        app.dialogs.filter((dialog) => /whole number/u.test(dialog.message)).length,
        2,
        "both out-of-range answers must be refused"
    );
});

test("only the PDF files choice explains the selection, each part on its own line", () => {
    const { inspectModule } = require("../ports/inspect-module.cjs");
    const { defaultAnswers } = require("../../../src/finder/quick-action/settings-model.js");
    const { dialogSetting } = inspectModule(require.resolve("../../../src/finder/quick-action/dialogs.js"), ["dialogSetting"]);
    const app = createFakeApp();
    const context = previewContext(2, ["/a/"], { selectedFolders: 0 });
    dialogSetting(app, "mode", defaultAnswers(), context);
    dialogSetting(app, "paperSize", defaultAnswers(), context);
    const [mode, paper] = app.listPrompts.map(({ settings }) => settings.withPrompt);
    const lines = mode.split("\n");
    assert.equal(lines.length, 3);
    assert.equal(lines[2], CONTROLS.mode.prompt);
    assert.match(lines[1], /^For this selection: /u);
    assert.equal(paper, CONTROLS.paperSize.prompt);
});
