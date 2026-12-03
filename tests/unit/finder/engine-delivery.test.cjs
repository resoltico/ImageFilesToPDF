"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");
const { createFakeObjC } = require("../ports/fake-objc.cjs");
const { inspectModule } = require("../ports/inspect-module.cjs");
const { previewContext } = require("../ports/preview-context.cjs");
const { PREVIEW, scriptedChild, hooks, session, engineLines } = require("../ports/finder-engine-fixture.cjs");
const { VERSION, MINIMUM_NODE_VERSION } = require("../../../src/core/product.js");
const { DEFAULT_SETTINGS } = require("../../../src/core/settings.js");
const { message } = require("../../../src/core/messages.js");

const RECEIPT = { settings: DEFAULT_SETTINGS, duplicates: [], skipped: [], state: "complete", documents: [], rejected: [], issues: [], diagnostics: [] };
const CONTEXT = previewContext(1);
const HELLO = { type: "hello", version: VERSION, runtime: MINIMUM_NODE_VERSION, identity: "paired" };
const line = engineLines;
const { progressObserver } = inspectModule(require.resolve("../../../src/finder/quick-action/main.js"), ["progressObserver"]);
const { build, panelSink, APPEARANCE_DELAY } = inspectModule(require.resolve("../../../src/finder/quick-action/panel.js"),
    ["build", "panelSink", "APPEARANCE_DELAY"]);
const SAVED = { ...RECEIPT, documents: [{ state: "saved", sources: ["/in/a.png"], pages: 1, issues: [], intended: "/out/a.pdf", output: "/out/a.pdf" }] };
const PDF_PROGRESS = ["progressAssemblingPdf", "progressValidatingPdf", "progressSavingPdf"].map((phase) =>
    ({ type: "progress", phase, images: 1, done: 1, total: 1 }));

function afterSettings(output, options = {}) {
    const replies = {
        start: [line({ type: "settings-needed", context: CONTEXT })],
        settings: [line(PREVIEW)],
        create: output
    };
    return scriptedChild({ output: [line(HELLO)], answer: (event) => replies[event.type] ?? [], ...options });
}

test("the Finder panel receives each PDF phase regardless of how the pipe groups identical bytes", () => {
    const frames = [{ type: "settings-accepted", values: DEFAULT_SETTINGS }, ...PDF_PROGRESS, { type: "outcome", receipt: SAVED }].map(line);
    for (const output of [frames, [frames.join("")]]) {
        const painted = [];
        const { ns, objc } = createFakeObjC();
        const view = build(ns, objc);
        view.panel = new Proxy(view.panel, {
            get(target, property, receiver) {
                if (property === "display") { painted.push([view.headline.stringValue, view.detail.stringValue]); }
                return Reflect.get(target, property, receiver);
            }
        });
        let now = 0;
        const observer = progressObserver(() => panelSink(view, ns, () => now, () => undefined));
        now = APPEARANCE_DELAY;
        const engine = afterSettings(output);
        assert.deepEqual(session(engine, hooks(observer)).run(), SAVED);
        // Separate reads also paint while polling for Stop, so discard those repeats.
        assert.deepEqual(painted.filter(([headline], index) => index === 0 || headline !== painted[index - 1][0]),
            [["Assembling PDF", ""], ["Validating PDF", ""], ["Saving PDF", ""]]);
    }
});

test("Stop becoming pending during the read of a saved receipt never writes to the exited child", () => {
    const savedLine = line({ type: "outcome", receipt: SAVED });
    const accepted = line({ type: "settings-accepted", values: DEFAULT_SETTINGS });
    for (const output of [[accepted, savedLine], [accepted + PDF_PROGRESS.map(line).join("") + savedLine]]) {
        let requested = false;
        let broken = false;
        const engine = afterSettings(output);
        const { tick, send } = engine;
        engine.tick = () => {
            const bytes = tick();
            if (bytes.endsWith(savedLine)) { requested = true; }
            return bytes;
        };
        engine.send = (bytes) => {
            if (JSON.parse(bytes).type === "stop") { broken = true; }
            send(bytes);
        };
        engine.inputBroken = () => broken;
        assert.deepEqual(session(engine, hooks({ stopped: () => requested })).run(), SAVED);
        assert.deepEqual(engine.sent.map(({ type }) => type), ["start", "settings", "create"]);
        assert.equal(requested, true);
    }
});

test("Stop during delivery of a final outcome leaves the reporting pipe open", () => {
    const saved = line({ type: "outcome", receipt: SAVED });
    let requested = false;
    let broken = false;
    const engine = afterSettings([line({ type: "settings-accepted", values: DEFAULT_SETTINGS }), saved.slice(0, -1), "\n"],
        { diagnostic: "native input failure" });
    const { tick, send } = engine;
    engine.tick = () => {
        const bytes = tick();
        if (bytes === saved.slice(0, -1)) { requested = true; }
        return bytes;
    };
    engine.send = (bytes) => {
        if (JSON.parse(bytes).type === "stop") { broken = true; }
        send(bytes);
    };
    engine.inputBroken = () => broken;
    assert.deepEqual(session(engine, hooks({ stopped: () => requested })).run(), SAVED);
    assert.deepEqual(engine.sent.map(({ type }) => type), ["start", "settings", "create"]);
});

test("a progress frame after a complete receipt is refused while the saved path remains available", () => {
    const accepted = line({ type: "settings-accepted", values: DEFAULT_SETTINGS });
    const completed = line({ type: "outcome", receipt: SAVED });
    const engine = afterSettings([accepted, completed, line(PDF_PROGRESS[0])]);
    assert.throws(session(engine, hooks()).run, (error) => {
        assert.deepEqual(error.outcome, SAVED);
        assert.match(error.diagnostic.message, /out of order/u);
        return true;
    });
});

test("losing the engine after Create yields an unconfirmed outcome even before a receipt starts", () => {
    assert.throws(session(afterSettings([]), hooks()).run, (error) => {
        assert.deepEqual(error.outcome.documents, []);
        assert.deepEqual(error.outcome.issues, [{
            code: "outcome-unconfirmed", stage: "reporting", params: {}, message: message("engineOutcomeInterrupted")
        }]);
        return true;
    });
});

test("saved paths require an acknowledged Create", () => {
    const completed = line({ type: "outcome", receipt: SAVED });
    const exercise = (engine, overrides) => {
        assert.throws(session(engine, hooks(overrides)).run, (error) => {
            assert.equal(error.outcome.state, "incomplete");
            assert.deepEqual(error.outcome.documents, []);
            assert.ok(error.outcome.issues.some(({ code }) => code === "outcome-unconfirmed"));
            return true;
        });
    };
    exercise(afterSettings([completed]));
    const falseAcknowledgement = scriptedChild({
        output: [line(HELLO)],
        answer: (event) => event.type === "start" ? [
            line({ type: "settings-needed", context: CONTEXT }),
            line({ type: "settings-accepted", values: DEFAULT_SETTINGS }),
            completed
        ] : []
    });
    exercise(falseAcknowledgement, { stopped: () => falseAcknowledgement.sent.length > 0 });
    const progressOnly = afterSettings([line(PDF_PROGRESS[0]), completed]);
    exercise(progressOnly, { stopped: () => progressOnly.sent.some(({ type }) => type === "create") });
});

test("an interrupted document card arriving before Create is flagged and exposes no paths", () => {
    const frames = line({ type: "outcome", receipt: SAVED }).split("\n");
    const partial = `${frames.slice(0, 2).join("\n")}\n`;
    const engine = scriptedChild({ output: [line(HELLO)], answer: () => [partial] });
    assert.throws(session(engine, hooks()).run, (error) => {
        assert.deepEqual(error.outcome.documents, []);
        assert.ok(error.outcome.issues.some(({ code }) => code === "outcome-unconfirmed"));
        return true;
    });
});
