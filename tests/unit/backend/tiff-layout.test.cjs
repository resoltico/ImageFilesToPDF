"use strict";

const assert = require("node:assert/strict");
const { Buffer } = require("node:buffer");
const test = require("node:test");
const { pictureFacts } = require("../../../src/backend/picture-facts.js");

const rgba = { format: "TIFF", pages: 1, interpretation: "srgb", sampleFormat: "uchar", bands: 4 };
const classicHeader = "49492a0008000000";
const bigHeader = "4d4d002b000800000000000000000010";
const samplesPerPixel = "150103000100000004000000";
const classicExtraSample = "520103000100000002000000";
const bigExtraSample = "0152000300000000000000010001000000000000";
const classicEnd = "00000000";
const bigEnd = "0000000000000000";

function classic(...entries) {
    const count = Buffer.from([entries.length, 0]).toString("hex");
    return `${classicHeader}${count}${entries.join("")}${classicEnd}`;
}

function inspect(hex, fileSize) {
    const data = Buffer.from(hex, "hex");
    const reads = [];
    const reader = { read(offset, size) {
        reads.push([offset, size]);
        return data.subarray(offset, offset + size);
    } };
    return { proof: pictureFacts(reader, fileSize ?? data.length, rgba), reads };
}

test("TIFF alpha evidence reads one ExtraSamples SHORT in both classic TIFF and BigTIFF", () => {
    const little = inspect(classic(samplesPerPixel, classicExtraSample));
    assert.deepEqual(little.proof, { kind: "still", count: 1, tiffAlpha: 2 });
    assert.deepEqual(little.reads, [[0, 4], [0, 8], [8, 2], [10, 24]]);
    const big = inspect(`${bigHeader}0000000000000001${bigExtraSample}${bigEnd}`);
    assert.deepEqual(big.proof, { kind: "still", count: 1, tiffAlpha: 1 });
    assert.deepEqual(big.reads, [[0, 4], [0, 16], [16, 8], [24, 20]]);
});

test("a decoded four-band TIFF is not proof of alpha when ExtraSamples is absent, ambiguous or not opacity", () => {
    const longType = "520104000100000002000000";
    const twoSamples = "520103000200000002000200";
    const unspecified = "520103000100000000000000";
    for (const entries of [
        [samplesPerPixel], [classicExtraSample, classicExtraSample], [longType], [twoSamples], [unspecified]
    ]) {
        assert.deepEqual(inspect(classic(...entries)).proof, { kind: "still", count: 1, tiffAlpha: null }, entries.join(" "));
    }
});

test("an out-of-file or over-budget directory does not lead to an ExtraSamples table read", () => {
    for (const [hex, size, reads] of [
        ["49492a0008100000000000000000", undefined, [[0, 4], [0, 8]]],
        [`${classicHeader}0300${classicExtraSample}${classicEnd}`, undefined, [[0, 4], [0, 8], [8, 2]]],
        [`${classicHeader}0100${classicExtraSample.slice(0, -2)}`, undefined, [[0, 4], [0, 8], [8, 2]]],
        [`${bigHeader}0000000000010000${bigExtraSample}${bigEnd}`, 2_000_000, [[0, 4], [0, 16], [16, 8]]]
    ]) {
        assert.deepEqual(inspect(hex, size), { proof: { kind: "still", count: 1, tiffAlpha: null }, reads });
    }
});

test("BigTIFF may describe ExtraSamples at the directory entry budget", () => {
    const count = 65535;
    const entryBytes = 20;
    const entries = Buffer.alloc(count * entryBytes);
    for (let tag = 0; tag < count; tag += 1) {
        entries.writeUInt16BE(tag, tag * entryBytes);
    }
    Buffer.from(bigExtraSample, "hex").copy(entries, 338 * entryBytes);
    const { proof } = inspect(Buffer.concat([
        Buffer.from(`${bigHeader}000000000000ffff`, "hex"), entries, Buffer.from(bigEnd, "hex")
    ]));
    assert.deepEqual(proof, { kind: "still", count: 1, tiffAlpha: 1 });
});

test("TIFFs with no qualified alpha layout skip the ExtraSamples probe", () => {
    const reader = { read() { assert.fail("The native layout must require alpha before reading the directory."); } };
    for (const facts of [{ ...rgba, bands: 3 }, { ...rgba, bands: 5 }, { ...rgba, interpretation: "cmyk" }]) {
        assert.deepEqual(pictureFacts(reader, 16, facts), { kind: "still", count: 1 });
    }
});
