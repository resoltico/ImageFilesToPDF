"use strict";

const { Buffer } = require("node:buffer");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { pdfWriter } = require("../../../src/engine/pdf-writer.js");

const placement = { widthPoints: 48, heightPoints: 48, leftPoints: 12, bottomPoints: 12, widthPixels: 8, heightPixels: 8 };
const geometry = { widthPoints: 72, heightPoints: 72, background: { red: 255, green: 255, blue: 255 } };
const checkpoint = () => undefined;

async function folder(context) {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), "iftp-prepared-raster-"));
    context.after(() => fs.rm(directory, { recursive: true, force: true }));
    return directory;
}

async function writePages(file, page, count = 1) {
    await using sink = await fs.open(file, "wx");
    const writer = pdfWriter(sink, geometry, count, checkpoint);
    await writer.start();
    for (let index = 0; index < count; index += 1) { await writer.append(page); }
    await writer.finish();
}

function edited(source, offset, value) {
    const bytes = Buffer.from(source);
    bytes[offset] = value;
    return bytes;
}

function insertAt(source, offset, bytes) {
    return Buffer.concat([source.subarray(0, offset), bytes, source.subarray(offset)]);
}

function jpegSegment(marker, payload) {
    const header = Buffer.from([255, marker, 0, 0]);
    header.writeUInt16BE(payload.length + 2, 2);
    return Buffer.concat([header, payload]);
}

module.exports = { placement, geometry, checkpoint, folder, writePages, edited, insertAt, jpegSegment };
