"use strict";

const assert = require("node:assert/strict");
const { Buffer } = require("node:buffer");
const test = require("node:test");
const { pictureFacts } = require("../../../src/backend/picture-facts.js");
const { imageInspection } = require("../../../src/backend/image-inspection.js");

function inspect(hex, format, beforeHeader = true) {
    const bytes = Buffer.from(hex, "hex");
    const read = (offset, length) => bytes.subarray(offset, offset + length);
    return pictureFacts({ read, scan: read }, bytes.length, { format, beforeHeader });
}

test("JPEG coding is decided from the frame marker and precision", async () => {
    const picture = (tag, precision) => `ffd8ff${tag}0008${precision}0002000203ffda0002ffd9`;
    for (const tag of ["c0", "c1", "c2"]) {
        assert.deepEqual(await inspect(picture(tag, "08"), "JPEG"), {
            kind: "still", count: 1, frame: { width: 2, height: 2, depth: 8, channels: 3 }
        });
    }
    for (const [tag, precision] of [["c1", "0c"], ["c3", "08"], ["c5", "08"], ["c9", "08"], ["cf", "08"]]) {
        assert.deepEqual(await inspect(picture(tag, precision), "JPEG"), { kind: "unsupported-jpeg-coding" });
    }
    assert.deepEqual(await inspect("ffd8ffc000070800020002ffda0002ffd9", "JPEG"), { kind: "malformed" });
    assert.deepEqual(await inspect("ffd8ffe200064d504600ffda0002ffd9", "JPEG"), { kind: "header-required" });
});

test("incomplete HEIF metadata and TIFF directory offsets are structural refusals", () => {
    const fileType = "0000000c6674797068656963";
    const meta = "000000086d657461";
    for (const hex of [fileType, meta]) {
        assert.deepEqual(inspect(hex, "HEIF"), { kind: "malformed" });
    }
    assert.deepEqual(inspect(fileType + meta, "HEIF"), { kind: "header-required" });
    for (const [hex, kind] of [
        ["49492a", "malformed"],
        ["49492a00", "malformed"],
        ["49492a00082400000000000000000000", "malformed"],
        ["49492a00040000000000000000000000", "malformed"],
        ["49492a0008000000000000000000", "header-required"],
        ["49492a000c0000000000000000000000", "malformed"],
        ["4d4d002a000000080000000000000000", "header-required"],
        ["49492b0008000000100000000000", "malformed"],
        ["49492b0008000000100000000000000000000000000000000000000000000000", "header-required"],
        ["49492b0008000000200000000000000000000000000000000000000000000000", "malformed"],
        ["4d4d002b00080000000000000000011000000000000000000000000000000000", "malformed"]
    ]) {
        assert.deepEqual(inspect(hex, "TIFF"), { kind }, hex);
    }
});

test("unsupported JPEG structure preempts any header command", async () => {
    const decoder = imageInspection({ run: () => assert.fail("A refused JPEG reached a header tool.") }, { vipsheader: "vipsheader" });
    const descriptor = await decoder.inspectOne({
        pictures(file, metadata) {
            assert.equal(file, "/sample.jpg");
            assert.deepEqual(metadata, { format: "JPEG", beforeHeader: true });
            return { kind: "unsupported-jpeg-coding" };
        }
    }, { path: "/sample.jpg", prefix: () => [0xff, 0xd8, 0xff] });
    assert.deepEqual(descriptor, { problem: "unsupported-jpeg-coding" });
});

test("a JPEG segment length missing from the observed file is damage, not a read failure", async () => {
    const decoder = imageInspection({ run: () => assert.fail("A truncated JPEG reached a header tool.") }, { vipsheader: "vipsheader" });
    for (const hex of ["ffd8ffe0", "ffd8ffe000"]) {
        const bytes = Buffer.from(hex, "hex");
        const read = (offset, length) => bytes.subarray(offset, offset + length);
        const inspectSize = (size) => decoder.inspectOne({
            pictures(unused, facts) { return pictureFacts({ read, scan: read }, size, facts); }
        }, { path: "/truncated.jpg", prefix: () => bytes });
        assert.equal((await inspectSize(bytes.length)).problem, "damaged", hex);
        // The same short response is inconclusive when the whole length field
        // should fit in the file size observed by the reader.
        assert.equal((await inspectSize(6)).problem, "unexaminable", hex);
    }
});
