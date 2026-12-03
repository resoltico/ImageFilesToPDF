"use strict";

const assert = require("node:assert/strict");
const { Buffer } = require("node:buffer");
const test = require("node:test");
const { FRAME_BYTES, fitsFrame, engineFrameReader, engineFrames } = require("../../../src/finder-wire/frames.js");

const MESSAGE_UNITS = 32 * 1024 * 1024;
const CHUNK_UNITS = 128 * 1024;
const encodeChunk = (chunk, more) => JSON.stringify({ chunk, more });

test("the Finder sender accepts the largest message and refuses one extra UTF-16 unit", () => {
    const held = "x".repeat(MESSAGE_UNITS - 1);
    const largest = engineFrames(`${held}\n`);
    const first = largest.next();
    assert.equal(first.done, false);
    assert.deepEqual(JSON.parse(first.value), { chunk: "x".repeat(CHUNK_UNITS), more: true });
    assert.throws(() => engineFrames(`${held}x\n`).next(), /transport limit/u);
});

test("the Finder receiver caps the whole sequence, including the final chunk", () => {
    const chunk = encodeChunk("x".repeat(CHUNK_UNITS), true);
    const reader = engineFrameReader();
    for (let units = 0; units < MESSAGE_UNITS; units += CHUNK_UNITS) {
        assert.equal(reader.accept(chunk), null);
    }
    assert.throws(() => reader.accept(encodeChunk("\n", false)), /transport limit/u);
});

test("the Finder receiver refuses a completed chunk sequence without its newline", () => {
    const reader = engineFrameReader();
    assert.throws(() => reader.accept(encodeChunk("{}", false)), /incomplete/u);
    assert.equal(engineFrameReader().accept(encodeChunk("{}\n", false)), "{}");
});

test("the frame cap is measured in UTF-8 bytes at the boundary", () => {
    const exact = `${"雪".repeat(Math.floor(FRAME_BYTES / 3))}x`;
    assert.equal(Buffer.byteLength(exact), FRAME_BYTES);
    const reader = engineFrameReader();
    assert.equal(reader.accept(exact), exact);
    assert.throws(() => reader.accept(`${exact}x`), /transport limit/u);
    assert.deepEqual([...engineFrames(`${exact}\n`)], [`${exact}\n`]);
});

test("single-byte frames at the limit are accepted and one extra byte is refused", () => {
    const exact = "a".repeat(FRAME_BYTES);
    assert.equal(fitsFrame(exact), true);
    assert.equal(fitsFrame(`${exact}a`), false);
    assert.equal(fitsFrame("é".repeat(FRAME_BYTES)), false);
});

test("chunk shape errors are refused independently of whether a sequence has started", () => {
    const full = "x".repeat(CHUNK_UNITS);
    for (const [value, more] of [[42, false], ["", false], [`${full}x`, false], [full, "false"], ["short", true]]) {
        assert.throws(() => engineFrameReader().accept(encodeChunk(value, more)), /order/u);
    }
    const legitimate = engineFrameReader();
    assert.equal(legitimate.accept(encodeChunk(full, true)), null);
    assert.equal(legitimate.accept(encodeChunk("\n", false)), full);
});

test("a message ending exactly on a chunk boundary uses a final non-continuation frame", () => {
    const message = `${"x".repeat(FRAME_BYTES + CHUNK_UNITS - 1)}\n`;
    const frames = [...engineFrames(message)];
    assert.equal(frames.length, message.length / CHUNK_UNITS);
    assert.equal(JSON.parse(frames.at(-1)).more, false);
    assert.equal(JSON.parse(frames.at(-1)).chunk.length, CHUNK_UNITS);
});
