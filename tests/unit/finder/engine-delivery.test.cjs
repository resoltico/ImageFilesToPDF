"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");
const { createFakeObjC } = require("../ports/fake-objc.cjs");
const { inspectModule } = require("../ports/inspect-module.cjs");
const { previewContext } = require("../ports/preview-context.cjs");
const { scriptedChild, hooks, session } = require("../ports/finder-engine-fixture.cjs");
const { VERSION, MINIMUM_NODE_VERSION } = require("../../../src/core/product.js");
const { DEFAULT_SETTINGS } = require("../../../src/core/settings.js");

const RECEIPT = { settings: DEFAULT_SETTINGS, duplicates: [], skipped: [], state: "complete", documents: [], rejected: [], issues: [], diagnostics: [] };
const CONTEXT = previewContext(1);
const HELLO = { type: "hello", version: VERSION, runtime: MINIMUM_NODE_VERSION, identity: "paired" };
const line = (event) => `${JSON.stringify(event)}\n`;
const { progressObserver } = inspectModule(require.resolve("../../../src/finder/quick-action/main.js"), ["progressObserver"]);
const { build, panelSink, APPEARANCE_DELAY } = inspectModule(require.resolve("../../../src/finder/quick-action/panel.js"),
    ["build", "panelSink", "APPEARANCE_DELAY"]);
const SAVED = { ...RECEIPT, documents: [{ state: "saved", sources: ["/in/a.png"], pages: 1, issues: [], output: "/out/a.pdf" }] };
const PDF_PROGRESS = ["progressAssemblingPdf", "progressValidatingPdf", "progressSavingPdf"].map((phase) =>
    ({ type: "progress", phase, images: 1, done: 1, total: 1 }));

function afterSettings(output, options = {}) {
    const replies = {
        start: [line({ type: "settings-needed", context: CONTEXT })],
        settings: output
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
        assert.deepEqual(engine.sent.map(({ type }) => type), ["start", "settings"]);
        assert.equal(requested, true);
    }
});

test("Stop during a partial outcome can still fail the live pipe and a later receipt stays attached", () => {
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
    assert.throws(session(engine, hooks({ stopped: () => requested })).run, (error) => {
        assert.deepEqual(error.outcome, SAVED);
        assert.equal(error.diagnostic.process, "native input failure");
        assert.equal(error.diagnostic.status, 0);
        return true;
    });
    assert.deepEqual(engine.sent.map(({ type }) => type), ["start", "settings", "stop"]);
});
