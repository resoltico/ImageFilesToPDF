"use strict";

const assert = require("node:assert/strict");
const { Buffer } = require("node:buffer");
const test = require("node:test");
const { pictureFacts } = require("../../../src/backend/picture-facts.js");

test("an ordinary HEIF file with a competing mini box is refused before native inspection", () => {
    const bytes = Buffer.from("00000010667479706176696600000000000000086d657461000000096d696e6900", "hex");
    const reader = { read: (offset, length) => bytes.subarray(offset, offset + length) };
    for (const facts of [{ beforeHeader: true }, { pages: 1 }]) {
        assert.deepEqual(pictureFacts(reader, bytes.length, { format: "HEIF", ...facts }), { kind: "ambiguous" });
    }
});
