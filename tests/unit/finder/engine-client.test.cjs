"use strict";
const { previewContext } = require("../ports/preview-context.cjs");

/*
 * The Finder action's side of the engine session: finding a Node that is new
 * enough, then exchanging JSON lines with a scripted engine child.
 */

const assert = require("node:assert/strict");
const test = require("node:test");
const { createFoundation, withFoundation } = require("../ports/fake-foundation.cjs");
const { VERSION, MINIMUM_NODE_VERSION } = require("../../../src/core/product.js");
const { OperationError, UserCanceled } = require("../../../src/core/errors.js");
const { message } = require("../../../src/core/messages.js");
const { DEFAULT_SETTINGS } = require("../../../src/core/settings.js");
const { chosenExecutableIssue } = require("../../../src/core/setup.js");
const loaded = {};
test.before(() => {
    Object.assign(loaded,
        require("../../../src/finder/quick-action/engine-client.js"),
        require("../ports/finder-engine-fixture.cjs"));
});

const RECEIPT = { settings: DEFAULT_SETTINGS, duplicates: [], skipped: [], state: "incomplete", documents: [], rejected: [], issues: [], diagnostics: [] };
const INVALID_SETTING = { code: "integer", stage: "settings", params: {}, message: "Invalid quality." };
const CONTEXT = previewContext(1);
const HELLO = { type: "hello", version: VERSION, runtime: MINIMUM_NODE_VERSION, identity: "paired" };
const OUTCOME = { type: "outcome", receipt: RECEIPT };

function rejectsWith(run, id) {
    assert.throws(run, (error) => error instanceof OperationError && error.message === message(id));
}

test("a conversation answers review and settings, reports progress, and returns the receipt", () => {
    const engine = loaded.scriptedChild({
        output: [loaded.engineLines(HELLO)],
        answer: (event) => ({
            start: [loaded.engineLines({ type: "progress", phase: "progressCheckingTools", images: 0, done: 0, total: 0 }), loaded.engineLines({ type: "review", context: CONTEXT })],
            continue: [loaded.engineLines({ type: "settings-needed", context: CONTEXT })],
            settings: [loaded.engineLines(loaded.PREVIEW)],
            create: [loaded.engineLines({ type: "settings-accepted", values: DEFAULT_SETTINGS }), loaded.engineLines(OUTCOME)]
        })[event.type] ?? []
    });
    const hookSet = loaded.hooks({ acceptSettings(values) { this.calls.push(["accepted", values]); } });
    const { run, launched, materialized } = loaded.session(engine, hookSet, { session: { chosen: { vips: "/v/vips", other: "/x" } } });
    assert.deepEqual(run(), RECEIPT);
    assert.deepEqual(hookSet.calls, [["progress", "progress"], ["review", 1], ["settings", null], ["accepted", DEFAULT_SETTINGS]]);
    assert.deepEqual(engine.sent, [{ type: "start", inputItems: ["/in/a.png"], toolPaths: { vips: "/v/vips" } },
        { type: "continue" }, { type: "settings", values: { quality: 80 }, destination: { kind: "beside-sources", mode: "combined" } }, { type: "create", previewId: 1 }]);
    assert.deepEqual(materialized, [[{ identity: "paired" }, "/temp"]]);
    assert.deepEqual(launched.at(-1), { executable: loaded.NODE, args: ["/temp/engine.cjs", "--serve"] });
    assert.equal(engine.inputFinished, true);
    assert.equal(engine.closedCount, 1);
});

test("chosen tools are passed on by name, and an explicit temporary directory is used as given", () => {
    const engine = loaded.scriptedChild({ output: [loaded.engineLines(HELLO)], answer: () => [loaded.engineLines(OUTCOME)] });
    const chosen = { node: loaded.NODE, vipsheader: "/p/vipsheader", pdfcpu: "/retired/pdfcpu" };
    const { run, materialized } = loaded.session(engine, loaded.hooks(), { session: { chosen, temporaryDirectory: "/elsewhere" } });
    run();
    assert.deepEqual(engine.sent[0].toolPaths, { vipsheader: "/p/vipsheader" });
    assert.deepEqual(materialized, [[{ identity: "paired" }, "/elsewhere"]]);
});
test("invalid settings are asked again, and a canceled settings form stops the engine", () => {
    const engine = loaded.scriptedChild({
        output: [loaded.engineLines(HELLO)],
        answer: (event) => ({
            start: [loaded.engineLines({ type: "settings-needed", context: CONTEXT })],
            settings: [loaded.engineLines({ type: "settings-invalid", issues: [INVALID_SETTING] })],
            stop: [loaded.engineLines({ type: "settings-invalid", issues: [INVALID_SETTING] }), loaded.engineLines(OUTCOME)]
        })[event.type] ?? []
    });
    let asked = 0;
    const hookSet = loaded.hooks({ settings() { asked += 1; if (asked === 2) { throw new UserCanceled(); } return {}; } });
    assert.deepEqual(loaded.session(engine, hookSet).run(), RECEIPT);
    // Once stopping, a further question is not answered.
    assert.deepEqual(engine.sent.map(({ type }) => type), ["start", "settings", "stop"]);
    assert.equal(asked, 2);
});

test("a canceled review is answered with cancel", () => {
    const engine = loaded.scriptedChild({
        output: [loaded.engineLines(HELLO)],
        answer: (event) => (event.type === "start" ? [loaded.engineLines({ type: "review", context: CONTEXT })] : [loaded.engineLines(OUTCOME)])
    });
    const hookSet = loaded.hooks({ review() { throw new UserCanceled(); } });
    loaded.session(engine, hookSet).run();
    assert.deepEqual(engine.sent.map(({ type }) => type), ["start", "cancel"]);
});

test("a hook's own failure is not taken for a cancel", () => {
    const engine = loaded.scriptedChild({ output: [loaded.engineLines(HELLO)], answer: () => [loaded.engineLines({ type: "review", context: CONTEXT })] });
    const failure = new Error("broken form");
    assert.throws(loaded.session(engine, loaded.hooks({ review() { throw failure; } })).run, (error) => error.cause === failure);
    assert.equal(engine.closedCount, 1);
});

test("a lost engine after review retains the settled omissions received by Finder", () => {
    const duplicates = [{ path: "/in/b.png", admitted: "/in/a.png", kind: "image" }];
    const skipped = [{ path: "/in/.hidden.png", code: "hidden" }];
    const context = { ...CONTEXT, duplicates, skipped };
    const engine = loaded.scriptedChild({
        output: [loaded.engineLines(HELLO)],
        answer: (event) => event.type === "start" ? [loaded.engineLines({ type: "review", context })] : [],
        status: 9, diagnostic: "Killed after review."
    });
    assert.throws(loaded.session(engine, loaded.hooks()).run, (error) => {
        assert.deepEqual(error.outcome.duplicates, duplicates);
        assert.deepEqual(error.outcome.skipped, skipped);
        assert.equal(error.outcome.settings, null);
        assert.deepEqual(error.outcome.issues, []);
        assert.deepEqual(error.outcome.documents, []);
        assert.deepEqual(error.diagnostic, { status: 9, message: "Killed after review." });
        return true;
    });
});

test("Stop is sent once, between reads, when the person asks for it", () => {
    let stopped = false;
    const engine = loaded.scriptedChild({
        output: [loaded.engineLines(HELLO)],
        answer: (event) => (event.type === "start" ? [loaded.engineLines({ type: "progress", phase: "progressCheckingTools", images: 0, done: 0, total: 0 }), "", loaded.engineLines(OUTCOME)] : [])
    });
    const hookSet = loaded.hooks({ progress() { stopped = true; }, stopped: () => stopped });
    loaded.session(engine, hookSet).run();
    assert.deepEqual(engine.sent.map(({ type }) => type), ["start", "stop"]);
});

test("messages out of order are refused", () => {
    for (const events of [
        [{ type: "settings-invalid", issues: [INVALID_SETTING] }],
        [{ type: "settings-needed", context: CONTEXT }, { type: "review", context: CONTEXT }],
        [{ type: "review", context: CONTEXT }, { type: "review", context: CONTEXT }],
        [{ type: "settings-needed", context: CONTEXT }, { type: "settings-needed", context: CONTEXT }]
    ]) {
        const engine = loaded.scriptedChild({ output: [loaded.engineLines(HELLO), ...events.map(loaded.engineLines)] });
        assert.throws(loaded.session(engine, loaded.hooks()).run, (error) =>
            [error, error.cause].some((item) => item?.message === message("engineMessageOrder")));
    }
});

test("extra or malformed output after a receipt leaves the receipt attached", () => {
    for (const trailing of [loaded.engineLines(HELLO), "{invalid\n"]) {
        for (const output of [[loaded.engineLines(OUTCOME), trailing], [loaded.engineLines(OUTCOME) + trailing]]) {
            const engine = loaded.scriptedChild({ output: [loaded.engineLines(HELLO), ...output] });
            assert.throws(loaded.session(engine, loaded.hooks()).run, (error) =>
                error.message === message("engineSessionFailed") && assert.deepEqual(error.outcome, RECEIPT) === undefined &&
                /out of order|not valid JSON/u.test(error.diagnostic.message));
        }
    }
});

test("an engine that ends badly fails the session, keeping what it said", () => {
    const silent = loaded.scriptedChild({ status: 2, diagnostic: "crashed" });
    assert.throws(loaded.session(silent, loaded.hooks()).run, (error) => error.message === message("engineSessionFailed") &&
        error.diagnostic.message === "crashed" && error.diagnostic.status === 2);
    for (const engine of [
        loaded.scriptedChild({ output: [loaded.engineLines(HELLO)], answer: () => [loaded.engineLines(OUTCOME)], status: 1 }),
        loaded.scriptedChild({ output: [loaded.engineLines(HELLO)], answer: () => [loaded.engineLines(OUTCOME)], inputBroken: true })
    ]) {
        assert.throws(loaded.session(engine, loaded.hooks()).run, (error) => error.message === message("engineSessionFailed") && error.diagnostic.message === message("engineSessionFailed") &&
            assert.deepEqual(error.outcome, RECEIPT) === undefined);
    }
    const unfinished = loaded.scriptedChild({ output: [loaded.engineLines(HELLO)] });
    assert.throws(loaded.session(unfinished, loaded.hooks()).run, (error) => error.message === message("engineSessionFailed") && error.outcome === undefined);
});

test("a last line without its end is rejected regardless of exit status", () => {
    rejectsWith(loaded.session(loaded.scriptedChild({ output: [loaded.engineLines(HELLO), "{\"type\""] }), loaded.hooks()).run, "engineMessageIncomplete");
    for (const engine of [loaded.scriptedChild({ output: [loaded.engineLines(HELLO), "{"], status: 1 }), loaded.scriptedChild({ output: [loaded.engineLines(HELLO), "{"], inputBroken: true })]) {
        rejectsWith(loaded.session(engine, loaded.hooks()).run, "engineMessageIncomplete");
    }
});

test("a hello from another version is refused", () => {
    const engine = loaded.scriptedChild({ output: [loaded.engineLines({ ...HELLO, version: "0.0.1" })] });
    assert.throws(loaded.session(engine, loaded.hooks()).run, (error) => error.message === message("engineVersionMismatch"));
});

test("Node is found only where it is executable, answers, and is new enough", () => {
    const engine = loaded.scriptedChild({ output: [loaded.engineLines(HELLO)], answer: () => [loaded.engineLines(OUTCOME)] });
    const versions = { [loaded.NODE]: () => loaded.versionChild("v20.0.0\n") };
    assert.throws(loaded.session(engine, loaded.hooks(), { versions }).run, (error) => error.issues.length === 1 &&
        error.issues[0].code === "runtime-unavailable" && error.issues[0].params.found[0].version === "20.0.0");
    const odd = { [loaded.NODE]: () => loaded.versionChild("not a version") };
    assert.throws(loaded.session(engine, loaded.hooks(), { versions: odd }).run, (error) => error.issues[0].params.found[0].version === undefined);
    const failing = { [loaded.NODE]: () => loaded.versionChild(`v${MINIMUM_NODE_VERSION}\n`, 1) };
    assert.throws(loaded.session(engine, loaded.hooks(), { versions: failing }).run, (error) => error.issues[0].params.found[0].version === MINIMUM_NODE_VERSION);
    const unlaunchable = { [loaded.NODE]: () => { throw new OperationError("no launch"); } };
    assert.throws(loaded.session(engine, loaded.hooks(), { versions: unlaunchable }).run, (error) => error.issues[0].params.found[0].path === loaded.NODE);
    const fault = new TypeError("fault");
    assert.throws(loaded.session(engine, loaded.hooks(), { versions: { [loaded.NODE]: () => { throw fault; } } }).run, (error) => error === fault);
    assert.throws(loaded.session(engine, loaded.hooks(), { session: { directories: ["/missing", "relative"] } }).run,
        (error) => error.issues.length === 1 && error.issues[0].params.found.length === 0);
});

test("a chosen Node that does not qualify is reported with the reason for the choice", () => {
    const engine = loaded.scriptedChild({ output: [loaded.engineLines(HELLO)], answer: () => [loaded.engineLines(OUTCOME)] });
    assert.throws(loaded.session(engine, loaded.hooks(), { session: { chosen: { node: "/chosen/node" } } }).run,
        (error) => error.issues.length === 2 && error.issues[1].code === "runtime-unavailable");
    const { run, launched } = loaded.session(engine, loaded.hooks(), { session: { chosen: { node: loaded.NODE }, directories: ["/ignored"] } });
    run();
    assert.equal(launched[0].executable, loaded.NODE);
});

test("the version check closes the child's input, closes the child, and reads only a plain version", () => {
    const engine = loaded.scriptedChild({ output: [loaded.engineLines(HELLO)], answer: () => [loaded.engineLines(OUTCOME)] });
    const probes = [];
    const probe = (output) => ({ [loaded.NODE]: () => { const child = loaded.versionChild(output); probes.push(child); return child; } });
    loaded.session(engine, loaded.hooks(), { versions: probe(`v${MINIMUM_NODE_VERSION}\n`) }).run();
    assert.equal(probes[0].inputFinished, true);
    assert.equal(probes[0].closedCount, 1);
    for (const [output, version] of [["26.13.12-rc.1\n", "26.13.12-rc.1"], ["26.13.1-dev", "26.13.1-dev"],
        ["26.13.12 (custom)", undefined], ["node 26.13.12", undefined]]) {
        assert.throws(loaded.session(engine, loaded.hooks(), { versions: probe(output) }).run,
            (error) => error.issues[0].params.found[0].version === version, output);
    }
    assert.throws(loaded.session(engine, loaded.hooks(), { session: { chosen: { node: "/chosen/node" } } }).run,
        (error) => assert.deepEqual(error.issues[0], chosenExecutableIssue("node", "/chosen/node")) === undefined);
});

test("an over-budget Node version probe is closed before materializing or launching an engine", () => {
    const child = loaded.versionChild("v".repeat(257));
    const { run, launched, materialized } = loaded.session(loaded.scriptedChild(), loaded.hooks(), { versions: { [loaded.NODE]: () => child } });
    rejectsWith(run, "engineFrameTooLarge");
    assert.equal(child.closedCount, 1);
    assert.deepEqual(launched, [{ executable: loaded.NODE, args: ["--version"] }]);
    assert.deepEqual(materialized, []);
});

test("the Node version limit accepts exactly its budget", () => {
    const engine = loaded.scriptedChild({ output: [loaded.engineLines(HELLO)], answer: () => [loaded.engineLines(OUTCOME)] });
    const version = `v${MINIMUM_NODE_VERSION}\n`;
    const accepted = loaded.versionChild(version.padEnd(256));
    const { run } = loaded.session(engine, loaded.hooks(), { versions: { [loaded.NODE]: () => accepted } });
    assert.deepEqual(run(), RECEIPT);
    assert.equal(accepted.closedCount, 1);
});

test("several lines arriving together are read one at a time", () => {
    const engine = loaded.scriptedChild({ output: [loaded.engineLines(HELLO) + loaded.engineLines({ type: "progress", phase: "progressCheckingTools", images: 0, done: 0, total: 0 })], answer: () => [loaded.engineLines(OUTCOME)] });
    const hookSet = loaded.hooks();
    assert.deepEqual(loaded.session(engine, hookSet).run(), RECEIPT);
    assert.deepEqual(hookSet.calls, [["progress", "progress"]]);
});

test("after a cancel nothing more is asked, and after the outcome Stop is not sent", () => {
    const engine = loaded.scriptedChild({
        output: [loaded.engineLines(HELLO)],
        answer: (event) => (event.type === "start" ? [loaded.engineLines({ type: "review", context: CONTEXT })] : [loaded.engineLines({ type: "settings-needed", context: CONTEXT }), loaded.engineLines(OUTCOME)])
    });
    const hookSet = loaded.hooks({ review() { throw new UserCanceled(); } });
    loaded.session(engine, hookSet).run();
    assert.deepEqual(engine.sent.map(({ type }) => type), ["start", "cancel"]);
    let pulses = 0;
    const late = loaded.scriptedChild({ output: [loaded.engineLines(HELLO)], answer: () => [loaded.engineLines(OUTCOME), ""] });
    loaded.session(late, loaded.hooks({ stopped: () => { pulses += 1; return pulses >= 3; } })).run();
    assert.deepEqual(late.sent.map(({ type }) => type), ["start"]);
});

test("Foundation is imported before Node is looked for", () => {
    const foundation = createFoundation({ executables: [loaded.NODE] });
    const engine = loaded.scriptedChild({ output: [loaded.engineLines(HELLO)], answer: () => [loaded.engineLines(OUTCOME)] });
    const { launch } = loaded.launcher(engine);
    const pass = () => undefined;
    const materialize = () => ({ path: "/e.cjs", verify: pass, checkIdentity: pass, close: pass });
    withFoundation(foundation, () => loaded.engineSession({ identity: "paired" }, [], loaded.hooks(), { directories: [loaded.BIN], launch, materialize }));
    assert.ok(foundation.state.imports.includes("Foundation"));
});

test("native child teardown cannot erase a verified outcome or an earlier transport fault", () => {
    for (const fault of [0, 7]) {
        const engine = loaded.scriptedChild({ output: [loaded.engineLines(HELLO), loaded.engineLines(OUTCOME)], status: fault, diagnostic: "native diagnostic" });
        engine.close = () => { throw new Error("Native watcher cleanup failed."); };
        assert.throws(loaded.session(engine, loaded.hooks()).run, (error) =>
            error.outcome.state === RECEIPT.state && error.diagnostic.message === "Native watcher cleanup failed." &&
            error.diagnostic.process === "native diagnostic" && Boolean(error.diagnostic.earlier) === (fault === 7));
    }
});

test("the invocation file remains owned until child settlement and is retained when settlement is uncertain", () => {
    for (const uncertain of [false, true]) {
        const order = [];
        const engine = loaded.scriptedChild({ output: [loaded.engineLines(HELLO)], answer: () => [loaded.engineLines(OUTCOME)] });
        engine.close = () => {
            order.push("settle child");
            if (uncertain) { throw new Error("Cannot establish that the child ended."); }
        };
        const materialize = () => ({
            path: "/dir/engine.cjs",
            verify: () => order.push("verify bytes"),
            checkIdentity: () => order.push("confirm identity"),
            close: () => order.push("close file")
        });
        const { run } = loaded.session(engine, loaded.hooks(), { session: { materialize } });
        if (uncertain) { assert.throws(run, (error) => error.outcome === RECEIPT || error.outcome?.state === RECEIPT.state); }
        else { assert.deepEqual(run(), RECEIPT); }
        assert.deepEqual(order, ["verify bytes", "confirm identity", "settle child", ...(uncertain ? [] : ["close file"])]);
    }
});

test("a native status observation fault retains both the current error and the verified receipt", () => {
    const engine = loaded.scriptedChild({ output: [loaded.engineLines(HELLO), loaded.engineLines(OUTCOME), "{invalid\n"] });
    engine.result = () => { throw new Error("No native status."); };
    assert.throws(loaded.session(engine, loaded.hooks()).run, (error) =>
        error.outcome.state === RECEIPT.state && error.diagnostic.statusObservation === "No native status.");
});

test("a Stop already requested at launch still waits for the hello and start", () => {
    const engine = loaded.scriptedChild({
        output: [loaded.engineLines(HELLO)],
        answer: ({ type }) => type === "start" ? ["", loaded.engineLines(OUTCOME)] : []
    });
    loaded.session(engine, loaded.hooks({ stopped: () => true })).run();
    assert.deepEqual(engine.sent.map(({ type }) => type), ["start", "stop"]);
});

test("cleanup after an early bridge fault reports both causes without inventing a receipt", () => {
    const engine = loaded.scriptedChild({ output: ["{bad json\n"] });
    engine.close = () => { throw new Error("Bridge cleanup failed."); };
    assert.throws(loaded.session(engine, loaded.hooks()).run, (error) =>
        error.outcome === undefined && error.diagnostic.earlier === "The engine message is not valid JSON." &&
        error.diagnostic.message === "Bridge cleanup failed.");
});

test("an engine that ends after the hello without a diagnostic explains the failure", () => {
    const engine = loaded.scriptedChild({ output: [loaded.engineLines(HELLO)] });
    assert.throws(loaded.session(engine, loaded.hooks()).run, (error) =>
        error.diagnostic.message === message("engineSessionFailed") && error.diagnostic.status === 0);
});

test("the Finder attaches the underlying phase violation to an out-of-order error", () => {
    const engine = loaded.scriptedChild({ output: [loaded.engineLines(HELLO), loaded.engineLines({ type: "settings-invalid", issues: [INVALID_SETTING] })] });
    assert.throws(loaded.session(engine, loaded.hooks()).run, (error) => error.cause?.message === message("engineMessageOrder"));
});

test("teardown after a bridge throws a non-error value retains both diagnostics", () => {
    const engine = loaded.scriptedChild({ output: [loaded.engineLines(HELLO)] });
    // eslint-disable-next-line no-throw-literal -- JavaScript for Automation can throw a non-error value.
    engine.tick = () => { throw null; };
    engine.close = () => { throw new Error("Could not close the watcher."); };
    assert.throws(loaded.session(engine, loaded.hooks()).run, (error) =>
        error.diagnostic.earlier === "Unknown error" && error.diagnostic.message === "Could not close the watcher.");
});

test("the paired client forwards exact intent and only sends Create after preview consent", () => {
    const destination = { kind: "file", path: "/out/report.pdf" };
    const plan = { settings: DEFAULT_SETTINGS, destination, documents: [{ sources: ["/in/a.png"], target: { kind: "exact-file", path: destination.path, occupancy: "available" } }] };
    const diagnostic = { code: "provisional-output-occupied", stage: "planning", params: { path: destination.path }, message: "Occupied." };
    for (const decision of [true, false, undefined, "Create", null]) {
        const engine = loaded.scriptedChild({
            output: [loaded.engineLines(HELLO)],
            answer: ({ type }) => ({
                start: [loaded.engineLines({ type: "settings-needed", context: CONTEXT })],
                settings: [loaded.engineLines({ type: "preview", previewId: 1, plan, issues: [], diagnostics: [diagnostic] })],
                create: [loaded.engineLines({ type: "settings-accepted", values: DEFAULT_SETTINGS }), loaded.engineLines(OUTCOME)],
                revise: [loaded.engineLines(OUTCOME)],
                stop: [loaded.engineLines(OUTCOME)]
            })[type] ?? []
        });
        const choice = loaded.hooks({ destination: () => ({ kind: "file", folder: "/out", filename: destination.path.split("/").at(-1) }), ...(decision === null ? { preview: undefined } : {
            preview(observed, issues, context, diagnostics) {
                assert.deepEqual(observed, plan);
                assert.deepEqual(issues, []);
                assert.deepEqual(context, CONTEXT);
                assert.deepEqual(diagnostics, [diagnostic]);
                return decision;
            }
        }) });
        assert.deepEqual(loaded.session(engine, choice).run(), RECEIPT);
        assert.deepEqual(engine.sent[1].destination, { kind: "file", folder: "/out", filename: "report.pdf" });
        const expected = new Map([[true, "create"], [false, "revise"]]);
        assert.deepEqual(engine.sent[2], expected.has(decision) ? { type: expected.get(decision), previewId: 1 } : { type: "stop" });
    }
});

test("Finder preserves reviewed evidence when a native bridge throws a null value", () => {
    const engine = loaded.scriptedChild({
        output: [loaded.engineLines(HELLO), loaded.engineLines({ type: "review", context: CONTEXT })]
    });
    const hook = loaded.hooks({
        review() {
            // eslint-disable-next-line no-throw-literal -- The native bridge can throw a non-error value.
            throw null;
        }
    });
    assert.throws(loaded.session(engine, hook).run, (error) =>
        error.outcome.settings === null && error.diagnostic.message === "Unknown error");
});

test("the Finder returns a protocol refusal only with its declared exit status", () => {
    for (const [status, messageId, accepted] of [[1, "clientProtocolRefused", true], [0, "clientProtocolRefused", false],
        [2, "clientProtocolRefused", false], [1, "engineSessionFailed", false]]) {
        const receipt = { ...RECEIPT, issues: [{ code: "protocol", stage: "transport", params: {}, messageId, message: "Invalid message." }] };
        const engine = loaded.scriptedChild({ status, output: [loaded.engineLines(HELLO), loaded.engineLines({ type: "outcome", receipt })] });
        const { run } = loaded.session(engine, loaded.hooks());
        if (accepted) { assert.deepEqual(run(), receipt); }
        else { assert.throws(run, (error) => error.outcome.issues[0].messageId === messageId); }
    }
});
