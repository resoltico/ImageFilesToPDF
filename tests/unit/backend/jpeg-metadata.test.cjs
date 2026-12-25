"use strict";

const assert = require("node:assert/strict");
const { Buffer } = require("node:buffer");
const test = require("node:test");
const { jpegMetadataKind } = require("../../../src/backend/jpeg-metadata.js");
const { pictureFacts } = require("../../../src/backend/picture-facts.js");

test("JPEG metadata observations use standard marker prefixes and never read beyond their segment", () => {
    for (const [marker, data, length, expected] of [
        [0xe1, "Exif\0\0ignored", 15, "exif"],
        [0xe1, "ignoredExif\0\0", 15, null],
        [0xe1, "Exif\0\0ignored", 7, null],
        [0xe1, "http://ns.adobe.com/xap/1.0/\0padding to cross the longer prefix", 66, "xmp"],
        [0xe1, "http://ns.adobe.com/xmp/extension/\0", 37, "xmp"],
        [0xe1, "Exif\0garbage", 14, null],
        [0xfe, "", 2, "comment"],
        [0xe2, "Exif\0\0", 8, null]
    ]) {
        const bytes = Buffer.from(data);
        const reader = { read(offset, count) {
            assert.equal(offset, 4);
            assert.ok(count <= length - 2);
            return bytes.subarray(0, count);
        } };
        assert.equal(jpegMetadataKind(reader, marker, 0, length), expected);
    }
});

test("JPEG qualification includes post-scan metadata but not metadata beyond the primary EOI", async () => {
    const scan = Buffer.from("ffd8ffda00060102030408fffe0003aaffd9", "hex");
    const trailer = Buffer.from("ffe10008457869660000", "hex");
    const bytes = Buffer.concat([scan, trailer]);
    const read = (offset, length) => bytes.subarray(offset, offset + length);
    assert.deepEqual(await pictureFacts({ read, scan: read }, bytes.length, { format: "JPEG" }),
        { kind: "still", count: 1, primaryEnd: scan.length, jpegMetadata: ["comment"] });
});

test("JPEG qualification reports metadata markers before the first scan", async () => {
    const bytes = Buffer.from("ffd8ffe10008457869660000fffe0003aaffda00060102030408ffd9", "hex");
    const read = (offset, length) => bytes.subarray(offset, offset + length);
    assert.deepEqual(await pictureFacts({ read, scan: read }, bytes.length, { format: "JPEG" }),
        { kind: "still", count: 1, jpegMetadata: ["exif", "comment"] });
});
