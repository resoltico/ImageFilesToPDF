"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");
const { Buffer } = require("node:buffer");
const { heifPrimaryColor } = require("../../../src/backend/heif-color.js");
const { sourceIssues } = require("../../../src/core/source-policy.js");

function box(tag, ...contents) {
    const payload = Buffer.concat(contents);
    const header = Buffer.alloc(8);
    header.writeUInt32BE(header.length + payload.length);
    header.write(tag, 4, "ascii");
    return Buffer.concat([header, payload]);
}

function parseMeta(...contents) {
    const bytes = box("meta", Buffer.alloc(4), ...contents);
    return heifPrimaryColor({ read: (start, length) => bytes.subarray(start, start + length) }, 8, bytes.length);
}

function itemColor(association, primary = "000000000001") {
    const profile = box("colr", Buffer.from("nclx"), Buffer.from("0001000d000180", "hex"));
    const hdr = box("colr", Buffer.from("nclx"), Buffer.from("00090012000900", "hex"));
    return parseMeta(box("pitm", Buffer.from(primary, "hex")),
        box("iprp", box("ipco", profile, hdr, box("colr", Buffer.from("prof"))),
            box("ipma", Buffer.from(association, "hex"))));
}

const SDR = { kind: "nclx", primaries: 1, transfer: 13, matrix: 1, fullRange: true };
const HLG = { kind: "nclx", primaries: 9, transfer: 18, matrix: 9, fullRange: false };
const image = { format: "HEIF", width: 32, height: 24, bands: 3, pages: 1, orientation: 1, interpretation: "srgb", sampleFormat: "uchar" };

test("only associated properties on the selected primary item drive HEIF color policy", () => {
    const table = "00000000000000020001018100020182";
    const sdr = itemColor(table);
    assert.deepEqual(sdr, { state: "declared", primary: 1, signals: [SDR] });
    assert.deepEqual(sourceIssues({ ...image, heifColor: sdr }), []);
    const hdr = itemColor(table, "000000000002");
    assert.deepEqual(hdr, { state: "declared", primary: 2, signals: [HLG] });
    assert.equal(sourceIssues({ ...image, heifColor: hdr })[0].messageId, "unsupportedHeifHdr");
    const conflict = itemColor("00000000000000010001028103");
    assert.deepEqual(conflict.signals, [SDR, { kind: "icc" }]);
    assert.equal(sourceIssues({ ...image, heifColor: conflict })[0].messageId, "conflictingHeifColor");
});

test("absent and unqualified associations are distinct", () => {
    assert.deepEqual(itemColor("0000000000000001000100"), { state: "absent", primary: 1, signals: [] });
    for (const table of ["0000000000000001000102", "000000000000000100010104", "01000001000000010000000101"]) {
        assert.deepEqual(itemColor(table), { state: "unexamined" });
    }
    assert.deepEqual(itemColor("010000010000000100000001018001", "0100000000000001"), { state: "declared", primary: 1, signals: [SDR] });
});

test("unreadable ownership stays unexamined and unsupported property types stay unrecognized", () => {
    const unknown = { state: "unexamined" };
    const pitm = box("pitm", Buffer.from("000000000001", "hex"));
    const table = box("ipma", Buffer.from("000000000000000100010101", "hex"));
    const empty = box("ipco");
    for (const primary of ["00000000", "010000000001"]) {
        assert.deepEqual(parseMeta(box("pitm", Buffer.from(primary, "hex")), box("iprp", empty, table)), unknown);
    }
    for (const association of ["00000000", "0200000000000001", "00000000000000010001", "00000000000000010001010100"]) {
        assert.deepEqual(itemColor(association), unknown);
    }
    for (const content of [table, box("ipco", Buffer.alloc(8, 0xff)), Buffer.concat([empty, box("ipma", Buffer.alloc(65537))])]) {
        assert.deepEqual(parseMeta(pitm, box("iprp", content, table)), unknown);
    }
    for (const payload of [Buffer.from("ncl"), Buffer.from("nclx000"), Buffer.from("nclc")]) {
        assert.deepEqual(parseMeta(pitm, box("iprp", box("ipco", box("colr", payload)), table)).signals, [{ kind: "unrecognized" }]);
    }
});
