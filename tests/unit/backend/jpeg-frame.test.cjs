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
        kind: "still", count: 1, frame: { width: 5, height: 3, depth: 8, channels: 3 }
    });
});
