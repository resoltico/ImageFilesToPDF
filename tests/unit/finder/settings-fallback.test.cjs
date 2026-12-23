"use strict";
const { previewContext } = require("../ports/preview-context.cjs");
const { inspectModule } = require("../ports/inspect-module.cjs");

const assert = require("node:assert/strict");
const test = require("node:test");
const { collectSettings } = inspectModule(require.resolve("../../../src/finder/quick-action/settings-form.js"), ["collectSettings"]);
const { defaultAnswers } = require("../../../src/finder/quick-action/settings-model.js");
const { createFakeApp } = require("../ports/fake-app.cjs");

const BRIDGE = { objc: {}, ns: {} };

function retryingPresenter(offered, throws) {
    return (bridge, spec) => {
        offered.push(spec);
        if (offered.length === 1) {
            return { answers: {
                ...defaultAnswers(), paperSize: "Letter", orientation: "Landscape", marginPercent: "0",
                mode: "separate", resolutionLimit: "bad", background: "#000000"
            } };
        }
        if (throws) {
            throw new Error("native window unavailable");
        }

        return null;
    };
}

function fallbackAfterRetry(throws) {
    const app = createFakeApp();
    const offered = [];

    app.chooseFromList = (choices, options) => {
        app.listPrompts.push({ choices, options });

        return options.defaultItems;
    };
    app.nextAnswer = "92";
    const settings = collectSettings(app, {
        context: previewContext(2, ["/Photos/"])
    }, BRIDGE, retryingPresenter(offered, throws));

    return { app, offered, settings };
}

test("fallback keeps submitted corrections and selection context after a native retry fails", () => {
    for (const throws of [false]) {
        const { app, offered, settings } = fallbackAfterRetry(throws);

        assert.deepEqual(settings, {
            paperSize: "Letter", orientation: "Landscape", marginPercent: "0", mode: "separate", imageMetadata: "strip",
            background: "#000000", resolutionLimit: 92, quality: 92
        });
        assert.match(offered[1].fullDetail, /2 images →/u);
        assert.match(app.listPrompts[0].options.withPrompt, /You have selected 2 images/u);
        assert.match(app.dialogs.at(-1).message, /Save to: \/Photos\//u);
        assert.equal(app.dialogs[0].options.defaultAnswer, "bad");
        assert.match(app.dialogs.at(-1).message, /^Create 2 single-page PDFs/u);
    }
});

test("a cancellation thrown by the native host never starts fallback", () => {
    const app = createFakeApp();
    const canceled = Object.assign(new Error("User canceled"), { errorNumber: -128 });

    assert.throws(() => collectSettings(app, {}, BRIDGE, () => { throw canceled; }),
        /Stopped\./u);
    assert.deepEqual(app.listPrompts, []);
    assert.deepEqual(app.dialogs, []);
});

test("a coding fault during correction is diagnosed instead of silently degrading", () => {
    assert.throws(() => fallbackAfterRetry(true), /native window unavailable/u);
});
