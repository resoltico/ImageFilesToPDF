"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");
const { Buffer } = require("node:buffer");
const { heifPrimaryColor } = require("../../../src/backend/heif-color.js");
const { INSPECTION_BUDGETS } = require("../../../src/core/limits.js");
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
    return heifPrimaryColor({
        read(start, length) {
            assert.ok(start >= 0 && start + length <= bytes.length, "read must fit inside the metadata");
            return bytes.subarray(start, start + length);
        }
    }, 8, bytes.length);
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
const primaryOne = box("pitm", Buffer.from("000000000001", "hex"));
const propertyOne = box("ipma", Buffer.from("000000000000000100010101", "hex"));
const sdrProperty = box("colr", Buffer.from("nclx"), Buffer.from("0001000d000180", "hex"));
const unexamined = { state: "unexamined" };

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

test("HEIF box sizes respect available bytes and allow empty and extended-size boxes", () => {
    const extended = Buffer.alloc(16);
    extended.writeUInt32BE(1);
    extended.write("free", 4, "ascii");
    extended.writeBigUInt64BE(16n, 8);
    const tail = box("free", Buffer.from("padding"));
    tail.writeUInt32BE(0);
    const properties = box("iprp", box("ipco", sdrProperty), propertyOne);
    const declared = { state: "declared", primary: 1, signals: [SDR] };
    assert.deepEqual(parseMeta(primaryOne, properties, box("free"), extended), declared);
    assert.deepEqual(parseMeta(primaryOne, properties, tail), declared);
    for (const malformed of [Buffer.alloc(3), Buffer.alloc(7), extended.subarray(0, 15)]) {
        // The next sibling supplies enough bytes for a whole header, but
        // reading across the end of the property container is still invalid.
        const broken = box("iprp", box("ipco", sdrProperty, malformed), propertyOne);
        assert.deepEqual(parseMeta(primaryOne, broken), unexamined);
        assert.deepEqual(parseMeta(primaryOne, properties, malformed), unexamined);
    }
    for (const size of [7, 9]) {
        const invalidSpan = box("free");
        invalidSpan.writeUInt32BE(size);
        assert.deepEqual(parseMeta(primaryOne, properties, invalidSpan), unexamined);
    }
    const shortHeader = Buffer.from("00000007667265", "hex");
    assert.deepEqual(parseMeta(primaryOne, properties, shortHeader, box("free")), unexamined);
    for (const size of [15n, 17n]) {
        const invalidSpan = Buffer.from(extended);
        invalidSpan.writeBigUInt64BE(size, 8);
        assert.deepEqual(parseMeta(primaryOne, properties, invalidSpan), unexamined);
    }
});

test("HEIF box budget counts the meta, property and container children together", () => {
    const padding = box("free");
    const limit = INSPECTION_BUDGETS["heif-box-budget"];
    // The five other boxes are pitm, iprp, ipco, ipma and colr.
    const metaFillers = Array(Math.floor(limit / 4)).fill(padding);
    const propertyFillers = Array(limit - 5 - metaFillers.length).fill(padding);
    const properties = box("iprp", box("ipco", sdrProperty, ...propertyFillers), propertyOne);
    assert.deepEqual(parseMeta(primaryOne, properties, ...metaFillers), { state: "declared", primary: 1, signals: [SDR] });
    assert.deepEqual(parseMeta(primaryOne, properties, padding, ...metaFillers), unexamined);
});

test("HEIF color declarations require both a supported primary-item version and an association table", () => {
    const container = box("ipco", sdrProperty);
    const propertyBox = box("iprp", container, propertyOne);
    assert.deepEqual(parseMeta(box("free"), primaryOne, propertyBox), { state: "declared", primary: 1, signals: [SDR] });
    assert.deepEqual(parseMeta(propertyBox), unexamined);
    assert.deepEqual(parseMeta(box("pitm", Buffer.from("0200000000000001", "hex")), propertyBox), unexamined);
    assert.deepEqual(parseMeta(primaryOne, box("iprp", container, box("free"))), unexamined);
    const emptyTable = box("ipma", Buffer.alloc(8));
    assert.deepEqual(parseMeta(primaryOne, box("iprp", container, emptyTable)), { state: "absent", primary: 1, signals: [] });
    // A later ipma version may define a different entry layout.
    const unknownTable = box("ipma", Buffer.from("0200000000000001000000010101", "hex"));
    assert.deepEqual(parseMeta(primaryOne, box("iprp", container, unknownTable)), unexamined);
});

test("HEIF association widths, IDs and essential bits preserve property ownership", () => {
    const highPrimary = box("pitm", Buffer.from("0100000000010001", "hex"));
    const restrictedIcc = box("colr", Buffer.from("rICC"), Buffer.alloc(128));
    const container = box("ipco", restrictedIcc, ...Array(255).fill(box("free")), sdrProperty);
    const wide = box("ipma", Buffer.from("010000010000000200000001018001000100010281010001", "hex"));
    assert.deepEqual(parseMeta(highPrimary, box("iprp", container, wide)),
        { state: "declared", primary: 65_537, signals: [{ kind: "icc" }, SDR] });
    const truncated = box("ipma", Buffer.from("01000001000000010001000102000181", "hex"));
    assert.deepEqual(parseMeta(highPrimary, box("iprp", container, truncated)), unexamined);
    // The low flag bit alone selects two-byte associations.
    const narrow = box("ipma", Buffer.from("0000000200000001000103010082", "hex"));
    const narrowContainer = box("ipco", sdrProperty, box("ispe", Buffer.alloc(12)));
    assert.deepEqual(parseMeta(primaryOne, box("iprp", narrowContainer, narrow)),
        { state: "declared", primary: 1, signals: [SDR] });
});

function unrelatedAssociations(length) {
    const payload = Buffer.alloc(length);
    payload[0] = 1;
    let entryCount = 0;
    for (let start = 8; start < length;) {
        const count = Math.min(255, length - start - 5);
        payload.writeUInt32BE(entryCount + 2, start);
        payload.writeUInt8(count, start + 4);
        start += 5 + count;
        entryCount += 1;
    }
    payload.writeUInt32BE(entryCount, 4);
    return box("ipma", payload);
}

test("HEIF associations combine across tables within the aggregate payload limit", () => {
    const container = box("ipco", sdrProperty, box("colr", Buffer.from("rICC"), Buffer.alloc(128)));
    const second = box("ipma", Buffer.from("010000010000000100000001010002", "hex"));
    const remaining = 65_536 - (propertyOne.length - 8) - (second.length - 8);
    const withinLimit = box("iprp", container, propertyOne, unrelatedAssociations(remaining), second);
    assert.deepEqual(parseMeta(primaryOne, withinLimit), { state: "declared", primary: 1, signals: [SDR, { kind: "icc" }] });
    const overLimit = box("iprp", container, propertyOne, unrelatedAssociations(remaining + 1), second);
    assert.deepEqual(parseMeta(primaryOne, overLimit), unexamined);
});

test("HEIF color properties distinguish the NCLX type and decode its full-range bit", () => {
    for (const payload of [Buffer.from("ncl"), Buffer.from("nclc0000000")]) {
        // Leave the short color property at the end of metadata to catch overreads.
        const properties = box("iprp", propertyOne, box("ipco", box("colr", payload)));
        assert.deepEqual(parseMeta(primaryOne, properties),
            { state: "declared", primary: 1, signals: [{ kind: "unrecognized" }] });
    }
    const limitedRange = box("colr", Buffer.from("nclx"), Buffer.from("00090012000901", "hex"));
    assert.deepEqual(parseMeta(primaryOne, box("iprp", box("ipco", limitedRange), propertyOne)),
        { state: "declared", primary: 1, signals: [HLG] });
});
