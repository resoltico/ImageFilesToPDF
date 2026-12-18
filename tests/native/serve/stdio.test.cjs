"use strict";

const assert = require("node:assert/strict");
const { Buffer } = require("node:buffer");
const { spawn } = require("node:child_process");
const { once } = require("node:events");
const path = require("node:path");
const { Writable } = require("node:stream");
const test = require("node:test");
const { FRAME_BYTES } = require("../../../src/finder-wire/frame-size.js");
const { DEFAULT_SETTINGS } = require("../../../src/core/settings.js");
const { lineWriter } = require("../../../src/serve/stdio.js");

const ENGINE = path.resolve(__dirname, "../../../src/serve/entry.js");
const PRELOAD = path.resolve(__dirname, "../faults/preload.cjs");
const HELLO = { type: "hello", version: "6.0.0", runtime: process.versions.node, identity: "peer" };
const PROGRESS = { type: "progress", done: 1, total: 3, images: 1, phase: "progressFindingImages" };

function engine(fault) {
    const child = spawn(process.execPath, [...(fault ? ["--require", PRELOAD] : []), ENGINE, "--serve"], {
        stdio: ["pipe", "pipe", "pipe"], timeout: 5000, killSignal: "SIGKILL",
        env: { ...process.env, ...(fault ? { IFTP_TEST_FAULT: fault } : {}) }
    });
    let stderr = "", stdout = "";
    child.stdout.setEncoding("utf8").on("data", (chunk) => { stdout += chunk; });
    child.stderr.setEncoding("utf8").on("data", (chunk) => { stderr += chunk; });
    child.stdin.on("error", () => undefined);
    const completion = once(child, "close").then(([status, signal]) => ({ status, signal, stdout, stderr }));
    return { child, completion };
}

test("the Finder engine refuses over-budget input before EOF", async () => {
    const { child, completion } = engine();
    child.stdin.write(Buffer.alloc(FRAME_BYTES, 97));
    child.stdin.write("b");
    const result = await completion;
    assert.deepEqual([result.status, result.signal], [1, null]);
    const frames = result.stdout.trimEnd().split("\n").map((line) => JSON.parse(line));
    assert.deepEqual(frames.map(({ type }) => type), ["hello", "outcome-start", "outcome-entry", "outcome-end"]);
    const [, opening, { entry }] = frames;
    assert.equal(opening.state, "incomplete");
    assert.equal(entry.field, "issues");
    assert.deepEqual([entry.value.code, entry.value.stage], ["protocol", "transport"]);
    assert.match(entry.value.diagnostic.message, /transport limit/u);
    assert.equal(result.stderr, "");
});

test("a synchronous failure writing hello exits the source engine without a frame", async () => {
    const { completion } = engine("stdout-write-throws");
    const result = await completion;
    assert.deepEqual([result.status, result.signal, result.stdout], [1, null, ""]);
});

test("a stalled writer admits three controls and one event per pending progress phase until its deadline", async (context) => {
    context.mock.timers.enable({ apis: ["setTimeout"] });
    const frames = [];
    const output = new Writable({ write(bytes) { frames.push(JSON.parse(bytes)); } });
    const send = lineWriter(output);
    const first = send(HELLO);
    const phase = send(PROGRESS);
    const controls = [send(HELLO), send(HELLO)];
    const duplicate = send(PROGRESS);
    const excess = send(HELLO);
    let duplicateAccepted = null, excessAccepted = null;
    const early = [];
    for (const admitted of [first, phase, ...controls]) { admitted.then((value) => early.push(value)); }
    duplicate.then((value) => { duplicateAccepted = value; });
    excess.then((value) => { excessAccepted = value; });
    await Promise.resolve();
    assert.equal(duplicateAccepted, true);
    assert.equal(excessAccepted, false);
    assert.deepEqual(early, []);
    context.mock.timers.tick(9999);
    assert.equal(output.destroyed, false);
    context.mock.timers.tick(1);
    assert.deepEqual(await Promise.all([first, phase, ...controls]), [false, false, false, false]);
    assert.equal(output.destroyed, true);
    assert.deepEqual(frames, [HELLO]);
});

test("an invalid engine event seals the writer before its next queued event", async () => {
    const frames = [];
    const output = new Writable({ write(bytes, encoding, done) { frames.push(JSON.parse(bytes)); done(); } });
    const send = lineWriter(output);
    const missingIdentity = send({ type: "hello", version: HELLO.version, runtime: HELLO.runtime });
    const next = send(HELLO);
    assert.deepEqual(await Promise.all([missingIdentity, next]), [false, false]);
    assert.deepEqual(frames, []);
    output.end();
});

test("the source writer sends its mandatory frame followed by a bounded continuation", async () => {
    const { engineFrameReader } = require("../../../src/finder-wire/frames.js");
    const { encodeMessage } = require("../../../src/finder-wire/protocol.js");
    const large = { ...HELLO, identity: "x".repeat(FRAME_BYTES) };
    const reader = engineFrameReader();
    const seen = [];
    const output = new Writable({
        write(bytes, encoding, done) {
            assert.ok(bytes.length <= FRAME_BYTES + 1);
            seen.push(reader.accept(bytes.toString("utf8").slice(0, -1)));
            done();
        }
    });
    try {
        assert.equal(await lineWriter(output)(large), true);
        assert.ok(seen.length > 1);
        assert.ok(seen.slice(0, -1).every((entry) => entry === null));
        assert.equal(seen.at(-1), encodeMessage("engine", large).slice(0, -1));
    } finally { output.end(); }
});

function disconnectOnSecondWrite() {
    const frames = [];
    const output = new Writable({
        write(bytes, encoding, done) {
            frames.push(JSON.parse(bytes.toString("utf8")));
            if (frames.length === 2) {
                done(Object.assign(new Error("Broken receiving pipe."), { code: "EPIPE" }));
            } else { done(); }
        }
    });
    return { send: lineWriter(output), frames };
}

test("a broken continuation suppresses later frames and queued events", async () => {
    const { send, frames } = disconnectOnSecondWrite();
    const large = { ...HELLO, identity: "x".repeat(FRAME_BYTES) };
    assert.deepEqual(await Promise.all([send(large), send(HELLO)]), [false, false]);
    assert.deepEqual(frames.map(({ more }) => more), [true, true]);
});

test("a broken document packet suppresses the outcome terminator and queued events", async () => {
    const { send, frames } = disconnectOnSecondWrite();
    const document = { state: "saved", sources: ["/a.png"], target: { kind: "automatic", path: "/a.pdf" }, embeddedSourceMetadata: 0, output: "/a.pdf", pages: 1, issues: [] };
    const receipt = { state: "complete", settings: DEFAULT_SETTINGS, documents: [document],
        rejected: [], duplicates: [], skipped: [], issues: [], diagnostics: [] };
    assert.deepEqual(await Promise.all([send({ type: "outcome", receipt }), send(HELLO)]), [false, false]);
    assert.deepEqual(frames.map(({ type }) => type), ["outcome-start", "outcome-document"]);
});
