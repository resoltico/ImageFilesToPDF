"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { Buffer } = require("node:buffer");
const { hasRasterSignature, SIGNATURE_BYTES } = require("../../../src/core/raster-signatures.js");

test("complete still-raster signatures match independently of appended bytes", () => {
    for (const hex of ["89504e470d0a1a0a", "ffd8ff", "49492a00", "4d4d002a", "49492b00", "4d4d002b", "000000186674797068656963", "000000186674797061766966", "52494646deadbeef57454250"]) {
        const prefix = Buffer.from(hex, "hex");
        assert.equal(hasRasterSignature(prefix), true, hex);
        assert.equal(hasRasterSignature(prefix.subarray(0, -1)), false, hex);
        assert.equal(hasRasterSignature(Buffer.concat([prefix, Buffer.from("extra")])), true, hex);
    }
    assert.equal(SIGNATURE_BYTES, 12);
});

test("the supported HEIF and AVIF brands accompany an ISO file-type box", () => {
    for (const brand of ["heic", "heix", "hevc", "hevx", "heim", "heis", "hevm", "hevs", "mif1", "msf1", "avif", "avis"]) {
        assert.ok(hasRasterSignature(Buffer.from(`\0\0\0\x18ftyp${brand}`)), brand);
    }
});

test("text, unrecognized container brands and a RIFF file with a different tag are refused", () => {
    for (const hex of ["", "6e6f7420616e20696d616765", "000000186674797069736f6d", "000000186672656568656963",
        "524946460000000057415645", "4e4f50450000000057454250", "0049492a00", "89004e470d0a1a0a"]) {
        assert.equal(hasRasterSignature(Buffer.from(hex, "hex")), false, hex);
    }
});
