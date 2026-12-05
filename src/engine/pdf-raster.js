"use strict";

const fs = require("node:fs/promises");
const { Buffer } = require("node:buffer");
const { JPEG_HEADER_RECORD_LIMIT } = require("../core/limits.js");
const { PNG_SIGNATURE, pdfJpegFrameLength, pdfJpegFrame } = require("../core/raster-signatures.js");

const COPY_BLOCK = 262144;

/* eslint-disable no-magic-numbers -- PNG and JPEG byte layout. */
async function read(handle, size, offset) {
    const bytes = Buffer.alloc(size);
    let used = 0;
    while (used < size) {
        const { bytesRead } = await handle.read(bytes, used, size - used, offset + used);
        if (!bytesRead) { throw new Error("Unexpected end of prepared raster."); }
        used += bytesRead;
    }
    return bytes;
}

async function* copy(handle, offset, size, checkpoint) {
    for (let copied = 0; copied < size;) {
        checkpoint();
        const length = Math.min(size - copied, COPY_BLOCK);
        yield await read(handle, length, offset + copied);
        copied += length;
    }
}

async function* pngData(handle, size, checkpoint) {
    let foundData = false;
    for (let offset = 33; offset + 12 <= size;) {
        checkpoint();
        const chunk = await read(handle, 8, offset);
        const length = chunk.readUInt32BE();
        const tag = chunk.toString("ascii", 4);
        const next = offset + length + 12;
        if (next > size) { break; }
        if (tag === "IDAT") {
            yield* copy(handle, offset + 8, length, checkpoint);
            foundData = true;
        } else if (tag === "IEND" && length === 0 && foundData && next === size) {
            return;
        } else if (/^[A-Z]/u.test(tag) || tag === "tRNS") {
            break;
        }
        offset = next;
    }
    throw new Error("Unexpected chunks in prepared PNG.");
}

async function png(handle, size, checkpoint) {
    const header = await read(handle, 33, 0);
    const [depth, type, ...methods] = header.subarray(24, 29);
    const channels = { 0: 1, 2: 3 }[type];
    if (!PNG_SIGNATURE.every((byte, index) => byte === header[index]) ||
        header.readUInt32BE(8) !== 13 || header.toString("ascii", 12, 16) !== "IHDR" ||
        !channels || ![8, 16].includes(depth) || methods.some(Boolean)) {
        throw new Error("Prepared PNG must be non-interlaced, opaque gray or RGB at 8 or 16 bits.");
    }
    return { width: header.readUInt32BE(16), height: header.readUInt32BE(20), depth, channels,
        filter: "FlateDecode", chunks: pngData(handle, size, checkpoint) };
}

async function jpeg(handle, size, checkpoint) {
    if ((await read(handle, 2, 0)).readUInt16BE() !== 0xffd8) { throw new Error("Invalid prepared JPEG."); }
    let offset = 2;
    for (let segment = 0; segment < JPEG_HEADER_RECORD_LIMIT && offset + 4 <= size; segment += 1) {
        checkpoint();
        const marker = await read(handle, 4, offset);
        const [prefix, tag] = marker;
        if (prefix !== 0xff || tag === 0xda || tag === 0xd9) { break; }
        // Each fill byte belongs to the prefix of the following marker.
        if (tag === 0xff) { offset += 1; } else {
            const length = marker.readUInt16BE(2);
            if (length < 2 || offset + 2 + length > size) { break; }
            const fields = pdfJpegFrameLength(tag, length);
            const frame = fields ? pdfJpegFrame(await read(handle, fields, offset + 4)) : null;
            if (frame) { return { ...frame, filter: "DCTDecode", chunks: copy(handle, 0, size, checkpoint) }; }
            offset += length + 2;
        }
    }
    throw new Error("Prepared JPEG must be 8-bit gray or RGB.");
}
/* eslint-enable no-magic-numbers */

async function pdfRaster(handle, { encoding, placement, primaryEnd }, checkpoint) {
    const { size } = await handle.stat();
    const raster = await (encoding === "jpeg" ? jpeg : png)(handle, primaryEnd ?? size, checkpoint);
    if (raster.width < 1 || raster.height < 1 ||
        raster.width > placement.widthPixels || raster.height > placement.heightPixels) {
        throw new Error("Prepared raster is outside the sampling bounds.");
    }
    return raster;
}

async function withPdfRaster(page, checkpoint, consume) {
    const input = await fs.open(page.path, "r");
    try { return await consume(await pdfRaster(input, page, checkpoint)); }
    finally { await input.close(); }
}

module.exports = { withPdfRaster };
