"use strict";
const assert = require("node:assert/strict");
const test = require("node:test");
const { Buffer } = require("node:buffer");
const { startChild } = require("../../../src/finder/quick-action/engine-child.js");
const { MINIMUM_NODE_VERSION } = require("../../../src/core/product.js");
const { createFoundation, withFoundation } = require("../ports/fake-foundation.cjs");
const loaded = {};
test.before(() => {
    Object.assign(loaded,
        require("../../../src/finder/quick-action/engine-client.js"),
        require("../ports/finder-engine-fixture.cjs"));
});

const NODE = "/opt/x/bin/node";
const ROOT = "/temp";
const FOLDER = `${ROOT}/iftp-engine-UUID-1`;
const FILE = `${FOLDER}/engine.cjs`;
const BUNDLE = { identity: "paired", source: "process.stdin.resume();" };

function invoke(launch, makeVersion) {
    const foundation = createFoundation({
        directories: [ROOT], executables: [NODE],
        children: (_executable, args) => args[0] === "--version"
            ? makeVersion ?? { stdout: [Buffer.from(`v${MINIMUM_NODE_VERSION}\n`)] }
            : launch
    });
    const run = () => withFoundation(foundation, () => loaded.engineSession(BUNDLE, ["/in/a.png"], loaded.hooks(),
        { chosen: { node: NODE }, directories: [], launch: startChild }));
    return { foundation, run };
}

test("a native refusal to launch releases the verified engine file before reporting the original launch issue", () => {
    const { foundation, run } = invoke({ launchFails: true });
    assert.throws(run, (error) => {
        assert.equal(error.diagnostic.settlement, "not-started");
        assert.equal(error.diagnostic.cleanup.length, 0);
        return true;
    });
    assert.deepEqual(foundation.state.removed, [FILE, FOLDER]);
    assert.deepEqual(foundation.state.observers, []);
    assert.equal(foundation.state.signal, 0);
});

test("launch exceptions retain their cause and release the pipes while leaving the engine file protected", () => {
    const failure = new Error("The native launch call threw.");
    const { foundation, run } = invoke({ launchError: failure });
    assert.throws(run, (error) => {
        assert.equal(error.cause, failure);
        assert.equal(error.diagnostic.settlement, "unconfirmed");
        return true;
    });
    const task = foundation.state.tasks.at(-1);
    assert.equal(task.input.closings, 1);
    assert.equal(task.stdout.closings, 1);
    assert.equal(task.stderr.closings, 1);
    assert.deepEqual(foundation.state.observers, []);
    assert.equal(foundation.state.signal, 0);
    assert.equal(foundation.state.files.get(FILE).content, BUNDLE.source);
    assert.deepEqual(foundation.state.removed, []);
});

test("an uncertain Node version launch is reported before any engine is materialized", () => {
    const failure = new Error("The version probe launch was uncertain.");
    const { foundation, run } = invoke({}, { launchError: failure });
    assert.throws(run, (error) => error.cause === failure && error.diagnostic.settlement === "unconfirmed");
    assert.deepEqual(foundation.state.writes, []);
    const preparation = invoke({}, { stdoutSetup: { armError: failure } });
    assert.throws(preparation.run, (error) => error.cause === failure && error.diagnostic.settlement === "not-started");
    assert.deepEqual(preparation.foundation.state.writes, []);
});

test("the Node finder reports failed rollback but can skip a clean native launch refusal", () => {
    const ordinary = invoke({}, { launchFails: true });
    assert.throws(ordinary.run, (error) => error.issues?.some(({ code }) => code === "runtime-unavailable"));
    const closeError = new Error("Cannot close version probe diagnostics.");
    const leaked = invoke({}, { launchFails: true, stderrSetup: { closeError } });
    assert.throws(leaked.run, (error) => {
        assert.equal(error.diagnostic.settlement, "not-started");
        assert.deepEqual(error.diagnostic.cleanup, [closeError.message]);
        return true;
    });
    assert.deepEqual(leaked.foundation.state.writes, []);
});

test("verification refusal keeps its original error and reports any additional cleanup failure", () => {
    const fault = new Error("The engine bytes changed before launch.");
    const cleanupFault = new Error("The invocation now contains an unfamiliar file.");
    for (const failCleanup of [false, true]) {
        let closed = false;
        const materialize = () => ({
            path: FILE,
            verify() { throw fault; },
            close() { closed = true; if (failCleanup) { throw cleanupFault; } }
        });
        const { run, launched } = loaded.session(loaded.scriptedChild(), loaded.hooks(), { session: { materialize } });
        assert.throws(run, (error) => {
            if (!failCleanup) { return error === fault; }
            assert.equal(error.cause, fault);
            assert.deepEqual(error.issues.map(({ message }) => message), [fault.message, cleanupFault.message]);
            assert.deepEqual(error.issues.map(({ stage }) => stage), ["setup", "cleanup"]);
            return true;
        });
        assert.ok(closed);
        assert.equal(launched.length, 1);
    }
});
