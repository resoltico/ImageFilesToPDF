"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");
const { createFakeObjC } = require("../ports/fake-objc.cjs");
const { inspectModule } = require("../ports/inspect-module.cjs");
const { previewContext } = require("../ports/preview-context.cjs");
const { VERSION, MINIMUM_NODE_VERSION } = require("../../../src/core/product.js");
const { DEFAULT_SETTINGS } = require("../../../src/core/settings.js");
const { message } = require("../../../src/core/messages.js");

const RECEIPT = { settings: DEFAULT_SETTINGS, duplicates: [], skipped: [], state: "complete", documents: [], rejected: [], issues: [], diagnostics: [] };
const CONTEXT = previewContext(1);
const HELLO = { type: "hello", version: VERSION, runtime: MINIMUM_NODE_VERSION, identity: "paired" };

const { build, panelSink, APPEARANCE_DELAY } = inspectModule(require.resolve("../../../src/finder/quick-action/panel.js"),
    ["build", "panelSink", "APPEARANCE_DELAY"]);

const loaded = {};
test.before(() => {
    Object.assign(loaded,
        require("../ports/finder-engine-fixture.cjs"),
        inspectModule(require.resolve("../../../src/finder/quick-action/main.js"), ["progressObserver"]));
});
const SAVED = { ...RECEIPT, documents: [{ state: "saved", sources: ["/in/a.png"], pages: 1, issues: [], target: { kind: "exact-file", path: "/out/a.pdf" }, embeddedSourceMetadata: 0, output: "/out/a.pdf" }] };
const PDF_PROGRESS = ["progressCreatingPdf", "progressValidatingPdf", "progressSavingPdf"].map((phase) =>
    ({ type: "progress", phase, images: 1, done: 1, total: 1 }));

function afterSettings(output, options = {}) {
    const replies = {
        start: [loaded.engineLines({ type: "settings-needed", context: CONTEXT })],
        settings: [loaded.engineLines(loaded.PREVIEW)],
        create: output
    };
    return loaded.scriptedChild({ output: [loaded.engineLines(HELLO)], answer: (event) => replies[event.type] ?? [], ...options });
}

test("the Finder panel receives each PDF phase regardless of how the pipe groups identical bytes", () => {
    const frames = [{ type: "settings-accepted", values: DEFAULT_SETTINGS }, ...PDF_PROGRESS, { type: "outcome", receipt: SAVED }].map(loaded.engineLines);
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
        const observer = loaded.progressObserver(() => panelSink(view, ns, () => now, () => undefined));
        now = APPEARANCE_DELAY;
        const engine = afterSettings(output);
        assert.deepEqual(loaded.session(engine, loaded.hooks(observer)).run(), SAVED);
        // Separate reads also paint while polling for Stop, so discard those repeats.
        assert.deepEqual(painted.filter(([headline], index) => index === 0 || headline !== painted[index - 1][0]),
            [["Creating PDF", ""], ["Validating PDF", ""], ["Saving PDF", ""]]);
    }
});

test("Stop becoming pending during the read of a saved receipt never writes to the exited child", () => {
    const savedLine = loaded.engineLines({ type: "outcome", receipt: SAVED });
    const accepted = loaded.engineLines({ type: "settings-accepted", values: DEFAULT_SETTINGS });
    for (const output of [[accepted, savedLine], [accepted + PDF_PROGRESS.map(loaded.engineLines).join("") + savedLine]]) {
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
        assert.deepEqual(loaded.session(engine, loaded.hooks({ stopped: () => requested })).run(), SAVED);
        assert.deepEqual(engine.sent.map(({ type }) => type), ["start", "settings", "create"]);
        assert.equal(requested, true);
    }
});

test("Stop during delivery of a final outcome leaves the reporting pipe open", () => {
    const saved = loaded.engineLines({ type: "outcome", receipt: SAVED });
    let requested = false;
    let broken = false;
    const engine = afterSettings([loaded.engineLines({ type: "settings-accepted", values: DEFAULT_SETTINGS }), saved.slice(0, -1), "\n"],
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
    assert.deepEqual(loaded.session(engine, loaded.hooks({ stopped: () => requested })).run(), SAVED);
    assert.deepEqual(engine.sent.map(({ type }) => type), ["start", "settings", "create"]);
});

test("a progress frame after a complete receipt is refused while the saved path remains available", () => {
    const accepted = loaded.engineLines({ type: "settings-accepted", values: DEFAULT_SETTINGS });
    const completed = loaded.engineLines({ type: "outcome", receipt: SAVED });
    const engine = afterSettings([accepted, completed, loaded.engineLines(PDF_PROGRESS[0])]);
    assert.throws(loaded.session(engine, loaded.hooks()).run, (error) => {
        assert.deepEqual(error.outcome, SAVED);
        assert.match(error.diagnostic.message, /out of order/u);
        return true;
    });
});

test("losing the engine after Create yields an unconfirmed outcome even before a receipt starts", () => {
    assert.throws(loaded.session(afterSettings([]), loaded.hooks()).run, (error) => {
        assert.deepEqual(error.outcome.documents, []);
        assert.deepEqual(error.outcome.issues, [{
            code: "outcome-unconfirmed", stage: "reporting", params: {}, message: message("engineOutcomeInterrupted"), messageId: "engineOutcomeInterrupted"
        }]);
        return true;
    });
});

test("saved paths require an acknowledged Create", () => {
    const completed = loaded.engineLines({ type: "outcome", receipt: SAVED });
    const exercise = (engine, overrides) => {
        assert.throws(loaded.session(engine, loaded.hooks(overrides)).run, (error) => {
            assert.equal(error.outcome.state, "incomplete");
            assert.deepEqual(error.outcome.documents, []);
            assert.ok(error.outcome.issues.some(({ code }) => code === "outcome-unconfirmed"));
            return true;
        });
    };
    exercise(afterSettings([completed]));
    const falseAcknowledgement = loaded.scriptedChild({
        output: [loaded.engineLines(HELLO)],
        answer: (event) => event.type === "start" ? [
            loaded.engineLines({ type: "settings-needed", context: CONTEXT }),
            loaded.engineLines({ type: "settings-accepted", values: DEFAULT_SETTINGS }),
            completed
        ] : []
    });
    exercise(falseAcknowledgement, { stopped: () => falseAcknowledgement.sent.length > 0 });
    const progressOnly = afterSettings([loaded.engineLines(PDF_PROGRESS[0]), completed]);
    exercise(progressOnly, { stopped: () => progressOnly.sent.some(({ type }) => type === "create") });
});

test("an interrupted document card arriving before Create is flagged and exposes no paths", () => {
    const frames = loaded.engineLines({ type: "outcome", receipt: SAVED }).split("\n");
    const partial = `${frames.slice(0, 2).join("\n")}\n`;
    const engine = loaded.scriptedChild({ output: [loaded.engineLines(HELLO)], answer: () => [partial] });
    assert.throws(loaded.session(engine, loaded.hooks()).run, (error) => {
        assert.deepEqual(error.outcome.documents, []);
        assert.ok(error.outcome.issues.some(({ code }) => code === "outcome-unconfirmed"));
        return true;
    });
});

test("every possible split of a clean terminal receipt survives a late Stop write", () => {
    const saved = loaded.engineLines({ type: "outcome", receipt: SAVED });
    const accepted = loaded.engineLines({ type: "settings-accepted", values: DEFAULT_SETTINGS });
    const requests = [];
    for (let split = 0; split <= saved.length; split += 1) {
        let pending = false;
        let broken = false;
        const engine = afterSettings([accepted, saved.slice(0, split), saved.slice(split)]);
        const { send, tick } = engine;
        engine.tick = () => {
            const frame = tick();
            if (frame === saved.slice(0, split)) { pending = true; }
            return frame;
        };
        engine.send = (text) => {
            if (JSON.parse(text).type === "stop") { broken = true; requests.push(split); }
            send(text);
        };
        engine.inputBroken = () => broken;
        assert.deepEqual(loaded.session(engine, loaded.hooks({ stopped: () => pending })).run(), SAVED, `split at ${split}`);
    }
    assert.ok(requests.length > 0, "the control must exercise a late Stop with a broken input pipe");
});

test("a throwing late Stop write starts settlement and retains a complete receipt", () => {
    const saved = loaded.engineLines({ type: "outcome", receipt: SAVED });
    const accepted = loaded.engineLines({ type: "settings-accepted", values: DEFAULT_SETTINGS });
    let pending = false;
    let inputSettled = false;
    const engine = afterSettings([accepted, saved.slice(0, 1), saved.slice(1)]);
    const { send, tick, finishInput } = engine;
    engine.tick = () => {
        const frame = tick();
        if (frame === saved.slice(0, 1)) { pending = true; }
        if (frame === saved.slice(1)) { assert.ok(inputSettled, "A failed Stop must start settlement before reading more."); }
        return frame;
    };
    engine.finishInput = () => { inputSettled = true; finishInput(); };
    engine.send = (text) => {
        if (JSON.parse(text).type === "stop") { throw new Error("Fixture closed input."); }
        send(text);
    };
    assert.deepEqual(loaded.session(engine, loaded.hooks({ stopped: () => pending })).run(), SAVED);
});

test("Stop only settles input early when the input broke", () => {
    const saved = loaded.engineLines({ type: "outcome", receipt: SAVED });
    const first = saved.slice(0, 1);
    const rest = saved.slice(1);
    const accepted = loaded.engineLines({ type: "settings-accepted", values: DEFAULT_SETTINGS });
    for (const brokenOnStop of [false, true]) {
        let pending = false;
        let broken = false;
        const engine = afterSettings([accepted, first, rest]);
        const { send, tick } = engine;
        engine.tick = () => {
            const frame = tick();
            if (frame === first) { pending = true; }
            if (frame === rest) { assert.equal(engine.inputFinished, brokenOnStop); }
            return frame;
        };
        engine.send = (text) => {
            if (JSON.parse(text).type === "stop") { broken = brokenOnStop; }
            send(text);
        };
        engine.inputBroken = () => broken;
        assert.deepEqual(loaded.session(engine, loaded.hooks({ stopped: () => pending })).run(), SAVED);
        assert.equal(engine.sent.at(-1).type, "stop");
    }
});

test("input failure outside the Stop write invalidates settlement even if the outcome arrived", () => {
    const saved = loaded.engineLines({ type: "outcome", receipt: SAVED });
    const accepted = loaded.engineLines({ type: "settings-accepted", values: DEFAULT_SETTINGS });
    for (const beforeCreate of [false, true]) {
        let broken = false;
        const engine = afterSettings([accepted, saved]);
        const { send, tick } = engine;
        engine.tick = () => {
            const frame = tick();
            if (frame.startsWith('{"type":"preview"') && beforeCreate) { broken = true; }
            if (frame === saved && !beforeCreate) { broken = true; }
            return frame;
        };
        engine.send = (text) => {
            if (JSON.parse(text).type === "create") { broken = false; }
            send(text);
        };
        engine.inputBroken = () => broken;
        assert.throws(loaded.session(engine, loaded.hooks()).run, (error) => {
            assert.deepEqual(error.outcome, SAVED);
            assert.equal(error.message, message("engineSessionFailed"));
            return true;
        });
    }
});
