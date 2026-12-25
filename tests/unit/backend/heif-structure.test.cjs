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

test("HEIF primary-item color comes from the payload of the top-level meta box", () => {
    const fileType = Buffer.from("00000014667479706d696631000000006d696631", "hex");
    const children = Buffer.from(
        // meta FullBox fields, pitm, iprp with one associated nclx property.
        "000000000000000e7069746d000000000001" +
        "00000037697072700000001b6970636f00000013636f6c726e636c780001000d000180" +
        "0000001469706d61000000000000000100010181", "hex");
    const color = { state: "declared", primary: 1,
        signals: [{ kind: "nclx", primaries: 1, transfer: 13, matrix: 1, fullRange: true }] };
    for (const header of ["000000516d657461", "000000016d6574610000000000000059", "000000006d657461"]) {
        const bytes = Buffer.concat([fileType, Buffer.from(header, "hex"), children]);
        const reader = { read: (offset, length) => bytes.subarray(offset, offset + length) };
        assert.deepEqual(pictureFacts(reader, bytes.length, { format: "HEIF", pages: 1 }),
            { kind: "still", count: 1, heifColor: color });
    }
});
