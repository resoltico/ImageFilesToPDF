"use strict";

const assert = require("node:assert/strict");
const { Buffer } = require("node:buffer");
const test = require("node:test");
const { pictureFacts } = require("../../../src/backend/picture-facts.js");
const { pdfJpegFrame, pdfJpegFrameLength } = require("../../../src/core/raster-signatures.js");

test("only supported frame markers with sufficient data yield PDF JPEG frame facts", () => {
    for (const marker of [0xc0, 0xc1, 0xc2]) {
        assert.equal(pdfJpegFrameLength(marker, 8), 6);
        assert.equal(pdfJpegFrameLength(marker, 7), 0);
    }
    assert.equal(pdfJpegFrameLength(0xc3, 17), 0);
    assert.deepEqual(pdfJpegFrame(Buffer.from("080003000503", "hex")), { width: 5, height: 3, depth: 8, channels: 3 });
    assert.equal(pdfJpegFrame(Buffer.from("080003000501", "hex")).channels, 1);
    assert.equal(pdfJpegFrame(Buffer.from("0c0003000503", "hex")), null);
    assert.equal(pdfJpegFrame(Buffer.from("080003000504", "hex")), null);
});

test("the single-image proof carries the first frame accepted by the PDF writer", async () => {
    const bytes = Buffer.from("ffd8ffc00011080003000503011100021100031100ffda0004010203ffd9", "hex");
    const read = (offset, length) => bytes.subarray(offset, offset + length);
    const metadata = { format: "JPEG", gainMap: false };
    assert.deepEqual(await pictureFacts({ read, scan: read }, bytes.length, metadata), {
        kind: "still", count: 1, frame: { width: 5, height: 3, depth: 8, channels: 3 }, jpegYcbcr: true
    });
});

test("a second SOF before the first scan makes the JPEG frame proof ambiguous", async () => {
    const sof = "ffc00011080003000503011100021100031100";
    const bytes = Buffer.from(`ffd8${sof}${sof}ffda0004010203ffd9`, "hex");
    const read = (offset, length) => bytes.subarray(offset, offset + length);
    assert.deepEqual(await pictureFacts({ read, scan: read }, bytes.length, { format: "JPEG" }), { kind: "ambiguous" });
});

test("standard YCbCr IDs permit passthrough unless JFIF or Adobe signaling is ambiguous or conflicting", async () => {
    const jpeg = Buffer.from("ffd8ffc00011080003000503011100021100031100ffda0004010203ffd9", "hex");
    const jfif = Buffer.from("ffe000104a46494600010100000100010000", "hex");
    const adobe = (transform) => Buffer.concat([Buffer.from("ffee000e41646f6265006400000000", "hex"), Buffer.from([transform])]);
    for (const [segments, expected, adobeTransform] of [
        [[], true, undefined], [[jfif], true, undefined], [[jfif, jfif], undefined, undefined],
        [[adobe(1)], true, 1], [[jfif, adobe(1)], true, 1],
        [[jfif, adobe(0)], undefined, 0], [[adobe(2)], undefined, 2], [[adobe(1), adobe(0)], undefined, null]
    ]) {
        const bytes = Buffer.concat([jpeg.subarray(0, 2), ...segments, jpeg.subarray(2)]);
        const read = (offset, length) => bytes.subarray(offset, offset + length);
        const result = await pictureFacts({ read, scan: read }, bytes.length, { format: "JPEG" });
        assert.equal(result.kind, "still");
        assert.equal(result.jpegYcbcr, expected);
        assert.equal(result.adobeTransform, adobeTransform);
    }
    [12, 15, 18].forEach((offset, index) => { jpeg[offset] = "RGB".charCodeAt(index); });
    const read = (offset, length) => jpeg.subarray(offset, offset + length);
    assert.equal((await pictureFacts({ read, scan: read }, jpeg.length, { format: "JPEG" })).jpegYcbcr, undefined);
});
