"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { Buffer } = require("node:buffer");
const { crc32 } = require("node:zlib");
const { inspectPng } = require("../../../src/core/png-count.js");
const { pngFixtures } = require("../../integration/lib/png-fixtures.cjs");

test("the chunk count limits work even when all preceding chunks are valid", () => {
    const { still } = pngFixtures();
    const prefix = still.subarray(0, -12);
    const end = still.subarray(-12);
    const ancillary = Buffer.from("00000000744558749642c585", "hex");
    const inspect = (extra) => {
        const bytes = Buffer.concat([prefix, ...Array(extra).fill(ancillary), end]);
        const source = { checksum: crc32, read: (offset, size) => bytes.subarray(offset, offset + size) };
        return inspectPng(source, bytes.length);
    };
    assert.deepEqual(inspect(131069), { kind: "still", count: 1 });
    assert.deepEqual(inspect(131070), { kind: "budget", code: "png-chunk-budget" });
});

test("a truncated PNG has damage evidence rather than a structure budget", () => {
    const bytes = Buffer.from("89504e470d0a1a0a", "hex");
    const reader = { read: (offset, size) => bytes.subarray(offset, offset + size) };
    assert.throws(() => inspectPng(reader, bytes.length), (error) => error.evidence === "damaged-source");
});
