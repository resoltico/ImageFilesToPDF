"use strict";

const assert = require("node:assert/strict");
const { Buffer } = require("node:buffer");
const { setImmediate } = require("node:timers");
const test = require("node:test");
const { PassThrough, Readable, Writable } = require("node:stream");
const { FRAME_BYTES } = require("../../../src/finder-wire/frame-size.js");
const { engineFrames, engineFrameReader } = require("../../../src/finder-wire/frames.js");
const { DEFAULT_SETTINGS } = require("../../../src/core/settings.js");
const loaded = {};
test.before(() => {
    Object.assign(loaded,
        require("../../../src/serve/stdio.js"),
        require("../../../src/finder-wire/protocol.js"));
});

test("Finder input frames count native bytes and decode split characters strictly", async () => {
    const utf8 = Buffer.from("é\n", "utf8");
    const input = loaded.utf8Lines(Readable.from([utf8.subarray(0, 1), utf8.subarray(1), Buffer.from("two\n")]));
    assert.deepEqual(await Array.fromAsync(input.messages), ["é", "two"]);
    for (const [parts, reason] of [
        [[Buffer.from([255, 10])], /UTF-8/u],
        [[Buffer.from("truncated")], /incomplete/u],
        [[Buffer.alloc(FRAME_BYTES, 97), Buffer.from("a")], /transport limit/u]
    ]) {
        const reader = loaded.utf8Lines(Readable.from(parts));
        await assert.rejects(reader.messages.next(), ({ issues }) => issues[0].code === "protocol" && reason.test(issues[0].diagnostic.message));
        reader.close();
    }
});

test("server and Finder round-trip large messages in bounded frames and reject corrupted sequences", async () => {
    const value = { type: "hello", version: "6.0.0", runtime: "26.13.1", identity: "😀".repeat(FRAME_BYTES) };
    const expected = loaded.encodeMessage("engine", value);
    const output = new PassThrough();
    output.setEncoding("utf8");
    const collected = Array.fromAsync(output);
    assert.equal(await loaded.lineWriter(output)(value), true);
    output.end();
    const frames = (await collected).join("").trimEnd().split("\n");
    const reader = engineFrameReader();
    assert.ok(frames.length > 1);
    assert.ok(frames.every((frame) => Buffer.byteLength(frame) <= FRAME_BYTES));
    assert.ok(frames.slice(0, -1).every((frame) => reader.accept(frame) === null));
    assert.equal(reader.accept(frames.at(-1)), expected.slice(0, -1));
    reader.accept(frames[0]);
    assert.equal(reader.incomplete, true);
    assert.throws(() => reader.accept("{}"), /incomplete/u);
    assert.throws(() => engineFrameReader().accept("a".repeat(FRAME_BYTES + 1)), /transport limit/u);
    assert.throws(() => engineFrameReader().accept('{"chunk":"wrong","more":true}'), /order/u);
    assert.throws(() => engineFrameReader().accept('{"chunk":'), /JSON/u);
    assert.deepEqual(engineFrames("{}\n"), { first: "{}\n", remaining: [] });
});

test("a backed-up Finder pipe retains control order with bounded progress writes", async () => {
    const observed = [];
    const output = new Writable({
        write(bytes, encoding, done) { observed.push(JSON.parse(bytes)); setImmediate(done); }
    });
    const send = loaded.lineWriter(output);
    const progress = { type: "progress", done: 1, total: 3, images: 1, phase: "progressFindingImages" };
    const hello = { type: "hello", version: "6.0.0", runtime: "26.13.1", identity: "peer" };
    const active = send(hello);
    await Promise.all(Array.from({ length: 100 }, () => send(progress)));
    assert.equal(await send(hello), true);
    assert.equal(await active, true);
    assert.deepEqual(observed, [hello, progress, hello]);
});

test("a Finder peer that stops draining cannot hold the engine writer open", async (context) => {
    context.mock.timers.enable({ apis: ["setTimeout"] });
    const output = new Writable({
        write() {
            // Simulate a pipe without a reader.
        }
    });
    const send = loaded.lineWriter(output);
    const hello = { type: "hello", version: "6.0.0", runtime: "26.13.1", identity: "peer" };
    const stalled = send(hello);
    await Promise.resolve();
    context.mock.timers.tick(10000);
    assert.equal(await stalled, false);
    assert.equal(output.destroyed, true);
    assert.equal(await send(hello), false);
});

test("the first packet must be written before the writer starts the receipt continuation", async () => {
    const packets = [];
    const output = new Writable({
        write(bytes, encoding, done) {
            packets.push(JSON.parse(bytes));
            done(new Error("output peer closed"));
        }
    });
    const receipt = { state: "incomplete", settings: DEFAULT_SETTINGS, documents: [],
        duplicates: [], skipped: [], rejected: [], issues: [], diagnostics: [] };
    assert.equal(await loaded.lineWriter(output)({ type: "outcome", receipt }), false);
    assert.deepEqual(packets, [{ type: "outcome-start", count: 0, state: "incomplete", settings: DEFAULT_SETTINGS }]);
});
