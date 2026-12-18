"use strict";

/*
 * The engine child process as the Finder action drives it through NSTask:
 * streamed output, collected diagnostics, input that may break, and SIGPIPE
 * ignored only while the child runs.
 */

const assert = require("node:assert/strict");
const test = require("node:test");
const { Buffer } = require("node:buffer");
const { createFoundation, withFoundation } = require("../ports/fake-foundation.cjs");
const { startChild } = require("../../../src/finder/quick-action/engine-child.js");
const { message } = require("../../../src/core/messages.js");
const { FRAME_BYTES } = require("../../../src/finder-wire/frame-size.js");

const NODE = "/opt/x/bin/node";

function drain(child) {
    let output = "";
    while (!child.closed()) { output += child.tick(); }
    return output;
}

test("output arrives in pieces, a character split across them is kept whole, and errors are collected", () => {
    const accent = Buffer.from("é", "utf8");
    const foundation = createFoundation({ children: () => ({
        stdout: [Buffer.from("{\"a\":\""), Buffer.concat([Buffer.from("x"), accent.subarray(0, 1)]), Buffer.concat([accent.subarray(1), Buffer.from("\"}\n")])],
        stderr: [Buffer.from("warn ")], status: 3, exitsWithoutInput: true
    }) });
    withFoundation(foundation, () => {
        const child = startChild(NODE, ["engine.cjs", "--serve"]);
        assert.equal(drain(child), "{\"a\":\"xé\"}\n");
        assert.deepEqual(child.result(), { status: 3, diagnostic: "warn " });
        child.close();
    });
    assert.deepEqual(foundation.state.launched, [{ executable: NODE, args: ["engine.cjs", "--serve"], environment: { LC_ALL: "C" } }]);
});

test("input is written until it closes, and a broken pipe is recorded rather than thrown", () => {
    const foundation = createFoundation({ children: () => ({ stdout: [], stderr: [] }) });
    withFoundation(foundation, () => {
        const child = startChild(NODE, ["engine.cjs"]);
        child.send("one\n");
        child.finishInput();
        child.send("two\n");
        assert.deepEqual(foundation.state.tasks[0].input.written, ["one\n"]);
        assert.equal(child.inputBroken(), false);
        child.close();
    });
    const broken = createFoundation({ children: () => ({ stdout: [], stderr: [], brokenInput: true }) });
    withFoundation(broken, () => {
        const child = startChild(NODE, ["engine.cjs"]);
        child.send("one\n");
        assert.equal(child.inputBroken(), true);
        child.send("two\n");
        child.close();
    });
    const unclosable = createFoundation({ children: () => ({ stdout: [], stderr: [], brokenClose: true, exitsWithoutInput: true }) });
    withFoundation(unclosable, () => {
        const child = startChild(NODE, ["engine.cjs"]);
        child.finishInput();
        assert.equal(child.inputBroken(), true);
        child.close();
    });
});

test("SIGPIPE is ignored while the child runs and the previous handling is restored", () => {
    const foundation = createFoundation({ children: () => ({ stdout: [], stderr: [] }) });
    foundation.state.signal = 7;
    withFoundation(foundation, () => { startChild(NODE, ["engine.cjs"]).close(); });
    assert.deepEqual(foundation.state.signals, [[13, 1], [13, 7]]);
    assert.equal(foundation.state.observers.length, 0);
});

test("a child that cannot launch, or ends in invalid UTF-8, is refused in the catalog's words", () => {
    const unlaunched = createFoundation({ children: () => ({ launchFails: true }) });
    withFoundation(unlaunched, () => {
        assert.throws(() => startChild(NODE, []), (error) => error.message === message("engineLaunchFailed") &&
            error.diagnostic.message === message("engineLaunchFailed") && error.diagnostic.settlement === "not-started");
    });
    const invalid = createFoundation({ children: () => ({ stdout: [Buffer.from([0xff])], stderr: [], exitsWithoutInput: true }) });
    withFoundation(invalid, () => {
        const child = startChild(NODE, []);
        assert.throws(() => drain(child), (error) => error.message === message("engineInvalidUtf8"));
    });
});

test("a partial observer setup closes its handles and preserves rollback errors before launch", () => {
    const armError = new Error("Cannot arm the second pipe.");
    const closeError = new Error("A read handle could not be closed.");
    const foundation = createFoundation({ children: () => ({ stderrSetup: { armError }, stdoutSetup: { closeError } }) });
    withFoundation(foundation, () => {
        assert.throws(() => startChild(NODE, []), (error) => {
            assert.equal(error.cause, armError);
            assert.equal(error.diagnostic.settlement, "not-started");
            assert.deepEqual(error.diagnostic.cleanup, [closeError.message]);
            return true;
        });
    });
    const [task] = foundation.state.tasks;
    assert.equal(task.input.closings, 1);
    assert.equal(task.stderr.closings, 1);
    assert.deepEqual(foundation.state.launched, []);
    assert.deepEqual(foundation.state.observers, []);
});

test("Foundation is set up as JXA needs it: imported, with typed blocks and a typed signal()", () => {
    const foundation = createFoundation({ children: () => ({ stdout: [], stderr: [] }) });
    withFoundation(foundation, () => { startChild(NODE, ["engine.cjs"]).close(); });
    assert.ok(foundation.state.imports.includes("Foundation"));
    assert.deepEqual(foundation.state.blocks, [["void", ["id"]], ["void", ["id"]]]);
    assert.deepEqual(foundation.state.bindings, [["signal", ["long", ["int", "long"]]]]);
});

test("a pipe is read only when it says it has data, and not re-armed after its end", () => {
    const foundation = createFoundation({ children: () => ({ stdout: [Buffer.from("a"), Buffer.from("b")], stderr: [], exitsWithoutInput: true }) });
    withFoundation(foundation, () => {
        const child = startChild(NODE, ["engine.cjs"]);
        assert.equal(drain(child), "ab");
        child.close();
    });
    assert.ok(foundation.state.handles.every((handle) => handle.ended && !handle.armedAfterEnd));
});

test("a child that exits before its output is read is drained before it counts as closed", () => {
    const foundation = createFoundation({ children: () => ({ stdout: [Buffer.from("late\n")], stderr: [Buffer.from("said")], exitsAtOnce: true }) });
    withFoundation(foundation, () => {
        const child = startChild(NODE, ["engine.cjs"]);
        assert.equal(child.closed(), false);
        assert.equal(drain(child), "late\n");
        assert.equal(child.result().diagnostic, "said");
        child.close();
    });
});

test("input closes once, and closing the child waits for it to exit", () => {
    const foundation = createFoundation({ children: () => ({ stdout: [Buffer.from("1"), Buffer.from("2")], stderr: [] }) });
    withFoundation(foundation, () => {
        const child = startChild(NODE, ["engine.cjs"]);
        child.finishInput();
        child.finishInput();
        child.close();
    });
    const [task] = foundation.state.tasks;
    assert.equal(task.input.closings, 1);
    assert.equal(task.running, false);
});

test("a child that has already exited when first asked is still read to its end", () => {
    const foundation = createFoundation({ children: () => ({ stdout: [Buffer.from("a"), Buffer.from("b")], stderr: [], exitedAtLaunch: true }) });
    withFoundation(foundation, () => {
        const child = startChild(NODE, ["engine.cjs"]);
        assert.equal(drain(child), "ab");
        child.close();
    });
});

test("an invalid UTF-8 continuation cannot accumulate past the Finder frame budget", () => {
    const invalid = createFoundation({ children: () => ({ stdout: [Buffer.alloc(FRAME_BYTES + 1, 0xff)] }) });
    withFoundation(invalid, () => {
        const child = startChild(NODE, []);
        assert.throws(child.tick, (error) => error.message === message("engineFrameTooLarge"));
        assert.throws(child.result, (error) => error.message === message("engineShutdownUnconfirmed"));
    });
});

test("malformed stderr cannot prevent reading a later stdout receipt or releasing its watchers", () => {
    const line = '{"type":"outcome"}\n';
    const foundation = createFoundation({ children: () => ({
        stdout: [Buffer.from("one\n"), Buffer.from(line)], stderr: [Buffer.from("warning\n"), Buffer.from([0xff])],
        exitsWithoutInput: true
    }) });
    withFoundation(foundation, () => {
        const child = startChild(NODE, []);
        assert.equal(drain(child), `one\n${line}`);
        assert.equal(child.result().diagnostic, `warning\n${message("engineInvalidUtf8")}\n`);
        child.close();
    });
    assert.deepEqual(foundation.state.observers, []);
    assert.ok(foundation.state.handles.every((handle) => handle.ended && !handle.armedAfterEnd));
});

test("oversized malformed stderr is dropped so later diagnostics and stdout still arrive", () => {
    const foundation = createFoundation({ children: () => ({
        stdout: [Buffer.from("terminal\n")],
        stderr: [Buffer.alloc(FRAME_BYTES + 1, 0xff), Buffer.from("later diagnostic\n")], exitsWithoutInput: true
    }) });
    withFoundation(foundation, () => {
        const child = startChild(NODE, []);
        assert.equal(drain(child), "terminal\n");
        assert.equal(child.result().diagnostic, `${message("engineFrameTooLarge")}\nlater diagnostic\n`);
        child.close();
    });
    assert.equal(foundation.state.observers.length, 0, "all Finder pipe observers must be removed");
    assert.deepEqual(foundation.state.observers, []);
});

test("exactly one frame of incomplete UTF-8 is held until the stream ends", () => {
    const foundation = createFoundation({ children: () => ({ stdout: [Buffer.alloc(FRAME_BYTES, 0xff)], exitsWithoutInput: true }) });
    withFoundation(foundation, () => {
        const child = startChild(NODE, []);
        assert.equal(child.tick(), "");
        assert.throws(() => drain(child), (error) => error.message === message("engineInvalidUtf8"));
    });
});

test("diagnostics stop growing at the diagnostic budget while both pipes still drain", () => {
    const size = 16384;
    const detail = "a".repeat(size - 1);
    const foundation = createFoundation({ children: () => ({
        stdout: [Buffer.from("one"), Buffer.from("two"), Buffer.from("three")],
        stderr: [Buffer.from(detail), Buffer.from("xyz"), Buffer.from("later")], exitsWithoutInput: true
    }) });
    withFoundation(foundation, () => {
        const child = startChild(NODE, []);
        assert.equal(drain(child), "onetwothree");
        assert.equal(child.result().diagnostic, `${detail}x`);
        child.close();
    });
});

test("child shutdown is bounded while an already settled pipe stays readable at its deadline", () => {
    const foundation = createFoundation({ children: () => ({ stdout: [Buffer.from("one"), Buffer.from("two")] }) });
    let uptime = 10;
    Object.defineProperty(foundation.$.NSProcessInfo.processInfo, "systemUptime", { get: () => uptime });
    withFoundation(foundation, () => {
        const stalled = startChild(NODE, []);
        assert.equal(stalled.tick(), "one", "the child has no shutdown deadline while stdin is open");
        stalled.finishInput();
        uptime = 19;
        assert.equal(stalled.tick(), "two");
        uptime = 20;
        assert.throws(stalled.close, (error) => error.message === message("engineShutdownUnconfirmed"));
        assert.ok(foundation.state.tasks[0].running);
        assert.equal(foundation.state.observers.length, 0);
        assert.equal(foundation.state.signal, 0);

        const finished = startChild(NODE, []);
        finished.finishInput();
        assert.equal(drain(finished), "onetwo");
        uptime = 30;
        assert.equal(finished.tick(), "");
        assert.equal(finished.result().status, 0);
        finished.close();
    });
});
