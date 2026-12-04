"use strict";

/*
 * How a notice is presented, as distinct from what it says.
 *
 * A completion dialog reports; it does not ask. Getting the buttons wrong
 * gives a person a Cancel for something already finished, and getting the
 * joining wrong runs several failures together into one sentence.
 */

const assert = require("node:assert/strict");
const test = require("node:test");
const { promptInteger } = require("../../../src/finder/quick-action/prompts.js");
const { CONTROLS } = require("../../../src/finder/quick-action/settings-model.js");
const { resolutionLimit: RESOLUTION } = CONTROLS;
const { readAnswers } = require("../../../src/finder/quick-action/settings-model.js");
const { defaultAnswers } = require("../../../src/finder/quick-action/settings-model.js");
const { createFakeApp } = require("../ports/fake-app.cjs");

test("a rejected answer is explained where it is corrected", () => {
    // This used to be a dialog of its own: it interrupted mid-answer, and the
    // prompt behind it came back with the typed value replaced by the
    // default -- so the one thing worth keeping, the value being corrected,
    // was the one thing thrown away. The reason now leads the prompt that
    // asks again, with what was typed still in it, and the Cancel on that
    // prompt is honored where the notice's never was.
    const app = createFakeApp();

    app.nextAnswer = ["3O0", "600"];
    assert.equal(promptInteger(app, RESOLUTION, "300"), 600);
    assert.equal(app.dialogs.length, 2, "one dialog per attempt, not two");

    const [, again] = app.dialogs;

    assert.equal(
        again.message,
        `Maximum resolution must be a whole number from 72 to 1,017.\n\n${RESOLUTION.prompt}`,
        "the reason, and then the question again"
    );
    assert.equal(again.options.defaultAnswer, "3O0", "holding what was typed");
    assert.deepEqual(again.options.buttons, ["Cancel", "OK"]);
    assert.equal(again.options.cancelButton, "Cancel");
});

test("the first time of asking has nothing to explain", () => {
    const app = createFakeApp();

    app.nextAnswer = ["600"];
    promptInteger(app, RESOLUTION, "300");
    assert.equal(app.dialogs[0].message, RESOLUTION.prompt);
    assert.equal(
        app.dialogs[0].options.defaultAnswer,
        "300",
        "and offers the setting's own default"
    );
});

test("the sentence a person reads is the same in either front end", () => {
    // The number rule was written three times over, and the form and the
    // dialogs said different things about the same answer.
    const app = createFakeApp();

    app.nextAnswer = ["1500", "600"];
    promptInteger(app, RESOLUTION, "300");

    const { problems } = readAnswers({ ...defaultAnswers(), resolutionLimit: "1500" });

    assert.equal(
        app.dialogs[1].message.split("\n")[0],
        problems.find((problem) => problem.key === "resolutionLimit").message
    );
});

test("the Finder fallback prompt keeps the locale when it reports a rejected value", () => {
    const app = createFakeApp();
    app.nextAnswer = ["1018", "600"];
    assert.equal(promptInteger(app, RESOLUTION, "300", "en-ZA"), 600);
    const [opening, retry] = app.dialogs;
    assert.equal(opening.message, "Maximum resolution (72–1\u00a0017 ppi):");
    assert.equal(opening.options.defaultAnswer, "300");
    assert.match(retry.message, /72 to 1\u00a0017\./u);
});
