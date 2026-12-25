"use strict";

const { INSPECTION_BUDGETS } = require("../core/limits.js");

/* ISO/IEC 14496-12 item-property associations. Only properties associated
 * with pitm describe the displayed item; other items can be thumbnails or
 * auxiliary images. No codec payloads or ICC payloads are loaded here. */
/* eslint-disable no-magic-numbers, no-bitwise -- ISO box field layouts and masks. */
const MAX_ASSOCIATION_BYTES = 65_536;

function fields(reader, start, length) {
    const bytes = reader.read(start, length);
    return new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
}

function ascii(reader, start, length) { return String.fromCharCode(...reader.read(start, length)); }

function boxAt(reader, offset, available) {
    if (available < 8) { return null; }
    const length = fields(reader, offset, 4).getUint32(0);
    let header = 8;
    let span = length || available;
    if (length === 1) {
        header = 16;
        if (available < header) { return null; }
        span = Number(fields(reader, offset + 8, 8).getBigUint64(0));
    }
    return span < header || span > available ? null
        : { type: ascii(reader, offset + 4, 4), start: offset + header, end: offset + span };
}

function boxes(reader, start, end, remaining) {
    const entries = [];
    for (let entry, offset = start; offset < end; offset = entry.end) {
        if (remaining.count === 0) { return null; }
        remaining.count -= 1;
        entry = boxAt(reader, offset, end - offset);
        if (!entry) { return null; }
        entries.push(entry);
    }
    return entries;
}

function primaryItem(reader, { start, end }) {
    if (end - start < 6) { return null; }
    const version = fields(reader, start, 1).getUint8(0);
    if (version === 0) { return fields(reader, start + 4, 2).getUint16(0); }
    return version === 1 && end - start >= 8 ? fields(reader, start + 4, 4).getUint32(0) : null;
}

function selectedProperties(table, { offset, width, count }, selected) {
    for (let index = 0; index < count; index += 1) {
        const position = offset + index * width;
        selected.add(width === 2 ? table.getUint16(position) & 0x7fff : table.getUint8(position) & 0x7f);
    }
}

function associations(reader, { start, end }, primary) {
    const length = end - start;
    if (length < 8) { return null; }
    const table = fields(reader, start, length);
    const version = table.getUint8(0);
    if (version > 1) { return null; }
    const idBytes = version === 0 ? 2 : 4;
    const width = (table.getUint8(3) & 1) === 0 ? 1 : 2;
    const entries = table.getUint32(4);
    const selected = new Set();
    let offset = 8;
    for (let entry = 0; entry < entries; entry += 1) {
        if (offset + idBytes + 1 > length) { return null; }
        const item = idBytes === 2 ? table.getUint16(offset) : table.getUint32(offset);
        const count = table.getUint8(offset + idBytes);
        offset += idBytes + 1;
        const next = offset + count * width;
        if (next > length) { return null; }
        if (item === primary) { selectedProperties(table, { offset, width, count }, selected); }
        offset = next;
    }
    return offset === length ? selected : null;
}

function colourProperty(reader, { start, end }) {
    if (end - start < 4) { return { kind: "unrecognized" }; }
    const type = ascii(reader, start, 4);
    if (type === "prof" || type === "rICC") { return { kind: "icc" }; }
    if (type !== "nclx" || end - start !== 11) { return { kind: "unrecognized" }; }
    const data = fields(reader, start + 4, 7);
    return { kind: "nclx", primaries: data.getUint16(0), transfer: data.getUint16(2), matrix: data.getUint16(4),
        fullRange: (data.getUint8(6) & 0x80) !== 0 };
}

function primaryProperties(reader, children, primary, remaining) {
    const container = children.find(({ type }) => type === "ipco");
    const tables = children.filter(({ type }) => type === "ipma");
    if (!container || tables.length === 0) { return null; }
    const properties = boxes(reader, container.start, container.end, remaining);
    if (!properties) { return null; }
    const selected = new Set();
    let tableBytes = 0;
    for (const table of tables) {
        tableBytes += table.end - table.start;
        if (tableBytes > MAX_ASSOCIATION_BYTES) { return null; }
        const indices = associations(reader, table, primary);
        if (!indices) { return null; }
        for (const index of indices) { selected.add(index); }
    }
    if ([...selected].some((index) => index > properties.length)) { return null; }
    return properties.flatMap((property, index) => property.type === "colr" && selected.has(index + 1) ? [colourProperty(reader, property)] : []);
}

function heifPrimaryColor(reader, start, end) {
    const remaining = { count: INSPECTION_BUDGETS["heif-box-budget"] };
    const children = boxes(reader, start + 4, end, remaining);
    if (!children) { return { state: "unexamined" }; }
    const primaryBox = children.find(({ type }) => type === "pitm");
    const properties = children.find(({ type }) => type === "iprp");
    const primary = primaryBox ? primaryItem(reader, primaryBox) : null;
    if (primary === null || !properties) { return { state: "unexamined" }; }
    const nested = boxes(reader, properties.start, properties.end, remaining);
    const signals = nested && primaryProperties(reader, nested, primary, remaining);
    return signals ? { state: signals.length > 0 ? "declared" : "absent", primary, signals }
        : { state: "unexamined" };
}
/* eslint-enable no-magic-numbers, no-bitwise */

module.exports = { heifPrimaryColor };
