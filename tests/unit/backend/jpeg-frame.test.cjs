"use strict";

const assert = require("node:assert/strict");
const { Buffer } = require("node:buffer");
const test = require("node:test");
const { pictureFacts } = require("../../../src/backend/picture-facts.js");
const { jpegStreamEnd } = require("../../../src/backend/jpeg-stream.js");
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

test("JPEG marker observers get segment bounds before entropy reads and can reject a segment", async () => {
    const input = Buffer.from("ffda0004010201ffd9", "hex");
    const read = (offset, length) => input.subarray(offset, offset + length);
    const noScan = () => assert.fail("A refused scan must not inspect entropy data.");
    assert.equal(await jpegStreamEnd({ read, scan: noScan }, 0, input.length, (marker, offset, length) => {
        assert.deepEqual([marker, offset, length], [0xda, 0, 4]);
        return false;
    }), null);
    const shortRead = (offset, length) => read(offset, length - 1);
    assert.equal(await jpegStreamEnd({ read: shortRead, scan: noScan }, 0, input.length), null);
    const invalid = Buffer.from("ffd8ffda0007010201ffd9", "hex");
    const readInvalid = (offset, length) => invalid.subarray(offset, offset + length);
    assert.equal(await jpegStreamEnd({ read: readInvalid, scan: noScan }, 2, invalid.length - 1,
        () => assert.fail("A segment that crosses the boundary must not be reported.")), null);
});

test("read the JPEG length only when its full field fits in the declared bounds", async () => {
    const input = Buffer.from("ffd8ffda0002", "hex");
    const read = (offset, length) => input.subarray(offset, offset + length);
    const noRead = () => assert.fail("A truncated length field cannot be read.");
    assert.equal(await jpegStreamEnd({ read: noRead, scan: noRead }, 2, input.length - 1), null);
    const markers = [];
    assert.equal(await jpegStreamEnd({ read, scan: noRead }, 2, input.length,
        (...fields) => markers.push(fields)), null);
    assert.deepEqual(markers, [[0xda, 2, 2]], "A segment ending at the bound is reported even if no EOI follows.");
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
