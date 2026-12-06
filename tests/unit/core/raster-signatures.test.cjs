"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { Buffer } = require("node:buffer");
const { rasterFormat, SIGNATURE_BYTES, isJpegFrame } = require("../../../src/core/raster-signatures.js");

test("complete still-raster signatures match independently of appended bytes", () => {
    for (const [hex, format] of [["89504e470d0a1a0a", "PNG"], ["ffd8ff", "JPEG"], ["49492a00", "TIFF"],
        ["4d4d002a", "TIFF"], ["49492b00", "TIFF"], ["4d4d002b", "TIFF"], ["000000186674797068656963", "HEIF"],
        ["000000186674797061766966", "HEIF"], ["52494646deadbeef57454250", "WebP"]]) {
        const prefix = Buffer.from(hex, "hex");
        assert.equal(rasterFormat(prefix), format, hex);
        assert.equal(rasterFormat(prefix.subarray(0, -1)), null, hex);
        assert.equal(rasterFormat(Buffer.concat([prefix, Buffer.from("extra")])), format, hex);
    }
    assert.equal(SIGNATURE_BYTES, 12);
});

test("the supported HEIF and AVIF brands accompany an ISO file-type box", () => {
    for (const brand of ["heic", "heix", "hevc", "hevx", "heim", "heis", "hevm", "hevs", "mif1", "msf1", "avif", "avis"]) {
        assert.ok(rasterFormat(Buffer.from(`\0\0\0\x18ftyp${brand}`)), brand);
    }
});

test("text, unrecognized container brands and a RIFF file with a different tag are refused", () => {
    for (const hex of ["", "6e6f7420616e20696d616765", "000000186674797069736f6d", "000000186672656568656963",
        "524946460000000057415645", "4e4f50450000000057454250", "0049492a00", "89004e470d0a1a0a"]) {
        assert.equal(rasterFormat(Buffer.from(hex, "hex")), null, hex);
    }
});

test("JPEG frame markers exclude tables, reserved extensions and arithmetic conditioning", () => {
    const frames = [0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd, 0xce, 0xcf];
    for (const marker of frames) { assert.equal(isJpegFrame(marker), true); }
    for (const marker of [0xbf, 0xc4, 0xc8, 0xcc, 0xd0]) { assert.equal(isJpegFrame(marker), false); }
});
