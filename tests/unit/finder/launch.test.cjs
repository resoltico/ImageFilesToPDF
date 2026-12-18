"use strict";

const assert = require("node:assert/strict");
const { Buffer } = require("node:buffer");
const test = require("node:test");
const { runInNewContext } = require("node:vm");
const { createFoundation, withFoundation } = require("../ports/fake-foundation.cjs");
const { launchFinder } = require("../../../src/finder/launch.js");
const { acknowledgeStartup } = require("../../../src/finder/ui-startup.js");
const { FRAME_BYTES } = require("../../../src/finder-wire/frame-size.js");
const { message } = require("../../../src/core/messages.js");

const ROOT = "/temp";
const UI_SOURCE = "globalThis.probe = 'Finder UI';";
const BYTE_LIMIT_OVERHEAD = 4;
const EXPECTED_POLL_MS = 50;
const EXPECTED_DEADLINE_MS = 10000;
const PER_SECOND = 1000;

function receiveHandle(foundation, observation, acknowledgement) {
    return {
        get waitForDataInBackgroundAndNotify() { observation.armed = true; return undefined; },
        get availableData() {
            assert.equal(observation.announced, true, "Reading without an announcement can block.");
            return { bytes: Buffer.from(acknowledgement) };
        },
        get closeFile() {
            assert.equal(foundation.state.observers.length, 0, "Remove the observer before closing the pipe.");
            observation.readyClosed += 1;
            if (observation.closeError) { throw observation.closeError; }
            return undefined;
        }
    };
}

function launchFixture({ acknowledgement = "R", announceAfter = 1, refused = false, exited = false } = {}) {
    const foundation = createFoundation({ directories: [ROOT] });
    const { $: ns } = foundation;
    const observation = { polls: [], ms: 0, armed: false, announced: false, readyClosed: 0, scriptClosed: 0, terminated: 0 };
    const receiver = receiveHandle(foundation, observation, acknowledgement);
    const pipe = { fileHandleForReading: receiver };
    const nullDevice = {};
    Object.defineProperty(ns.NSProcessInfo.processInfo, "systemUptime", { get: () => observation.ms / PER_SECOND });
    ns.NSRunLoop.currentRunLoop.runUntilDate = ({ seconds }) => {
        assert.equal(observation.armed, true);
        const ms = seconds * PER_SECOND;
        observation.polls.push(ms);
        observation.ms += ms;
        if (observation.polls.length === announceAfter) {
            observation.announced = true;
            receiver.observer?.({});
        }
    };
    ns.NSPipe = { pipe };
    ns.NSFileHandle = {
        fileHandleWithNullDevice: nullDevice,
        fileHandleForReadingAtPath(path) {
            const data = ns.NSData.dataWithContentsOfFile(path);
            observation.source = data.bytes.toString("utf8");
            observation.script = {
                isNil: () => false,
                readDataOfLength: () => data,
                seekToFileOffset(offset) { assert.equal(offset, 0); },
                get closeFile() { observation.scriptClosed += 1; return undefined; }
            };
            return observation.script;
        }
    };
    const task = {
        running: false,
        launchAndReturnError() {
            observation.attempted = true;
            if (refused) { return false; }
            task.running = !exited;
            return true;
        },
        get terminate() { observation.terminated += 1; task.running = false; return undefined; }
    };
    ns.NSTask = { alloc: { init: task } };
    return { foundation, observation, task, nullDevice, pipe };
}

function failureIs(key) {
    const expected = message(key);
    return (error) => error.message === expected;
}

function checkRelease(observation) {
    assert.equal(observation.readyClosed, 1);
    assert.equal(observation.scriptClosed, 1);
}

test("the launcher sends one snapshotted selection as JSON in the script descriptor", () => {
    const { foundation, observation, task, nullDevice, pipe } = launchFixture({ announceAfter: 2 });
    const inputs = [
        "/fixture/image with quotes \"; throw new Error('injected') \n.jpg",
        "/fixture/こんにちは.jpg"
    ];
    const previous = globalThis.iftpEmbeddedFinderUI;
    globalThis.iftpEmbeddedFinderUI = { finderUI: UI_SOURCE };
    try { withFoundation(foundation, () => launchFinder([inputs, { ignored: "Shortcuts parameters" }])); }
    finally { globalThis.iftpEmbeddedFinderUI = previous; }
    const sandbox = {};
    runInNewContext(observation.source, sandbox);
    assert.equal(sandbox.probe, "Finder UI");
    assert.equal(JSON.stringify(sandbox.iftpFinderInputs), JSON.stringify(inputs));
    assert.deepEqual(task.arguments.js, ["-l", "JavaScript", "-"]);
    assert.deepEqual(task.executableURL, { path: "/usr/bin/osascript" });
    assert.equal(task.standardInput, observation.script);
    assert.equal(task.standardOutput, pipe);
    assert.equal(task.standardError, nullDevice);
    assert.deepEqual(foundation.state.blocks, [["void", ["id"]]], "Foundation expects a void notification observer receiving an object");
    assert.equal(task.running, true);
    assert.deepEqual(observation.polls, [EXPECTED_POLL_MS, EXPECTED_POLL_MS]);
    assert.equal(observation.terminated, 0);
    checkRelease(observation);
});

test("the launcher accepts the precise UTF-8 frame bound and refuses the next byte before staging", () => {
    const { foundation, observation } = launchFixture();
    const prefix = "é";
    const fit = prefix + "x".repeat(FRAME_BYTES - Buffer.byteLength(prefix) - BYTE_LIMIT_OVERHEAD);
    assert.equal(Buffer.byteLength(JSON.stringify([fit])), FRAME_BYTES);
    withFoundation(foundation, () => launchFinder([fit], UI_SOURCE));
    assert.equal(observation.attempted, true);

    const excessive = launchFixture();
    const oversized = `${fit}x`;
    assert.equal(Buffer.byteLength(JSON.stringify([oversized])), FRAME_BYTES + 1);
    withFoundation(excessive.foundation, () => assert.throws(
        () => launchFinder([oversized], UI_SOURCE), failureIs("finderSelectionTooLarge")
    ));
    assert.equal(excessive.observation.attempted, undefined);
    assert.deepEqual(excessive.foundation.state.writes, []);
});

test("a refused launch closes inherited ends and never waits or terminates a process", () => {
    const { foundation, observation } = launchFixture({ refused: true });
    withFoundation(foundation, () => assert.throws(() => launchFinder(["/fixture"], UI_SOURCE), failureIs("finderScriptLaunchFailed")));
    assert.equal(observation.attempted, true);
    assert.deepEqual(observation.polls, []);
    assert.equal(observation.terminated, 0);
    checkRelease(observation);
});

test("an invalid startup acknowledgment terminates a running child", () => {
    for (const acknowledgement of ["X", "RR", [0xff]]) {
        const { foundation, observation, task } = launchFixture({ acknowledgement });
        const stop = Object.getOwnPropertyDescriptor(task, "terminate").get;
        const closedAtTermination = [];
        Object.defineProperty(task, "terminate", { get() {
            closedAtTermination.push(observation.readyClosed, observation.scriptClosed);
            return stop.call(this);
        } });
        withFoundation(foundation, () => assert.throws(() => launchFinder(["/fixture"], UI_SOURCE), failureIs("finderScriptNotReady")));
        assert.deepEqual(observation.polls, [EXPECTED_POLL_MS]);
        assert.equal(observation.terminated, 1);
        assert.deepEqual(closedAtTermination, [0, 0], "Terminate before closing the startup handles.");
        checkRelease(observation);
    }
});

test("EOF from an already-exited child is a startup failure without a redundant stop", () => {
    const { foundation, observation } = launchFixture({ acknowledgement: "", exited: true });
    withFoundation(foundation, () => assert.throws(() => launchFinder(["/fixture"], UI_SOURCE), failureIs("finderScriptNotReady")));
    assert.deepEqual(observation.polls, [EXPECTED_POLL_MS]);
    assert.equal(observation.terminated, 0);
    checkRelease(observation);
});

test("startup cleanup preserves whether the worker was acknowledged", () => {
    for (const acknowledgement of ["X", "R"]) {
        const { foundation, observation } = launchFixture({ acknowledgement });
        observation.closeError = new Error("pipe close failed");
        withFoundation(foundation, () => assert.throws(() => launchFinder(["/fixture"], UI_SOURCE), (error) => {
            assert.deepEqual(error.diagnostic.cleanup, ["pipe close failed"]);
            if (acknowledgement === "X") {
                assert.equal(error.cause.message, message("finderScriptNotReady"));
                assert.match(error.message, /did not acknowledge startup.*could not finish startup cleanup/su);
            } else {
                assert.equal(error.message, message("finderStartedCleanupFailed"));
            }
            return true;
        }));
        checkRelease(observation);
        assert.equal(observation.terminated, acknowledgement === "X" ? 1 : 0);
    }
});

test("the startup wait stops at its monotonic deadline when there is no data", () => {
    const { foundation, observation } = launchFixture({ announceAfter: Infinity });
    withFoundation(foundation, () => assert.throws(() => launchFinder(["/fixture"], UI_SOURCE), failureIs("finderScriptNotReady")));
    assert.equal(observation.ms, EXPECTED_DEADLINE_MS);
    assert.equal(observation.announced, false);
    assert.equal(observation.terminated, 1);
    checkRelease(observation);
});

test("the UI acknowledges with one ASCII byte and closes the startup channel", () => {
    const foundation = createFoundation();
    const events = [];
    foundation.$.NSFileHandle = { fileHandleWithStandardOutput: {
        writeData(data) { events.push([...data.bytes]); },
        get closeFile() { events.push("close"); return undefined; }
    } };
    acknowledgeStartup(foundation.$);
    assert.deepEqual(events, [[0x52], "close"]);
});
