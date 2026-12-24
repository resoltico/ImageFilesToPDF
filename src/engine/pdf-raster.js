"use strict";

const fs = require("node:fs/promises");
const { readSync } = require("node:fs");
const { Buffer } = require("node:buffer");
const { createHash } = require("node:crypto");
const { OperationError } = require("../core/errors.js");
const { message } = require("../core/messages.js");
const { jpegStreamEnd } = require("../backend/jpeg-stream.js");
const { jpegMetadataKind } = require("../backend/jpeg-metadata.js");
const { JPEG_HEADER_RECORD_LIMIT, MAX_EMBEDDED_PIXELS } = require("../core/limits.js");
const { PNG_SIGNATURE, isJpegFrame, pdfJpegFrameLength, pdfJpegFrame } = require("../core/raster-signatures.js");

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
    if (raster.width < 1 || raster.height < 1 || raster.width * raster.height > MAX_EMBEDDED_PIXELS ||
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

async function rasterEvidence(page, checkpoint) {
    return await withPdfRaster(page, checkpoint, async ({ chunks, ...descriptor }) => {
        const hash = createHash("sha256");
        for await (const chunk of chunks) { hash.update(chunk); }
        return { ...descriptor, srgb: page.colorSpace === "srgb", graySrgb: page.colorSpace === "gray-srgb",
            placement: page.placement, geometry: page.geometry,
            treatment: page.treatment, digest: hash.digest("hex") };
    });
}

/* eslint-disable no-magic-numbers -- JPEG marker framing. */
function jpegReader({ handle, read: readPdfBytes, path, checkpoint }, start) {
    return {
        read(position, length) {
            checkpoint();
            const bytes = Buffer.alloc(length);
            const found = readSync(handle.fd, bytes, 0, length, start + position);
            if (found !== length) { throw new OperationError(message("pdfReadbackUnverified", { path })); }
            return bytes;
        },
        scan: (position, length) => readPdfBytes(start + position, length)
    };
}

async function scanJpegFrame(local, { offset, size, metadata }, { frame, components }) {
    const end = await jpegStreamEnd(local, offset, size, (marker, start, length) => {
        // A prepared JPEG has a single frame with known height. Each scan
        // declares a nonempty subset of the frame's components.
        if (isJpegFrame(marker) || [0x00, 0xd8, 0xdc].includes(marker)) { return false; }
        if (marker !== 0xda) {
            metadata.add(jpegMetadataKind(local, marker, start, length));
            return true;
        }
        if (length < 8 || length > 6 + 2 * components.size) { return false; }
        const scan = local.read(start + 4, length - 2);
        const [count] = scan;
        if (length !== 6 + 2 * count) { return false; }
        const selected = new Set();
        for (let index = 0; index < count; index += 1) {
            const component = scan[1 + index * 2];
            if (!components.has(component) || selected.has(component)) { return false; }
            selected.add(component);
        }
        return true;
    });
    if (end?.kind === "budget") { return end; }
    metadata.delete(null);
    return end === size ? { ...frame, metadata } : null;
}

function frameOfSegment(local, offset, marker, size) {
    const length = marker.readUInt16BE(2);
    const end = offset + 2 + length;
    if (length < 2 || end >= size || [0x00, 0xd8, 0xd9].includes(marker[1])) { return null; }
    const fields = pdfJpegFrameLength(marker[1], length);
    if (!isJpegFrame(marker[1])) { return { end }; }
    if (!fields) { return null; }
    const frame = pdfJpegFrame(local.read(offset + 4, fields));
    if (!frame || length !== 2 + fields + 3 * frame.channels) { return null; }
    const entries = local.read(offset + 4 + fields, 3 * frame.channels);
    const components = new Set();
    for (let index = 0; index < entries.length; index += 3) { components.add(entries[index]); }
    return components.size === frame.channels ? { end, frame, components } : null;
}

async function jpegStreamFacts(io, start, size) {
    const local = jpegReader(io, start);
    if (size < 4 || local.read(0, 2).readUInt16BE() !== 0xffd8) { return null; }
    let picture = null;
    const metadata = new Set();
    for (let index = 0, offset = 2; index < JPEG_HEADER_RECORD_LIMIT; index += 1) {
        if (offset + 4 > size) { return null; }
        const marker = local.read(offset, 4);
        if (marker[0] !== 0xff) { return null; }
        if (marker[1] === 0xff) { offset += 1; }
        else {
            const segment = frameOfSegment(local, offset, marker, size);
            if (!segment) { return null; }
            if (marker[1] === 0xda) { return picture ? await scanJpegFrame(local, { offset, size, metadata }, picture) : null; }
            metadata.add(jpegMetadataKind(local, marker[1], offset, segment.end - offset - 2));
            if (segment.frame) {
                if (picture) { return null; }
                picture = segment;
            }
            offset = segment.end;
        }
    }
    return { kind: "budget" };
}
/* eslint-enable no-magic-numbers */

module.exports = { withPdfRaster, rasterEvidence, jpegStreamFacts };
