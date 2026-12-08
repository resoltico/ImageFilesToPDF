"use strict";

const { OperationError } = require("../core/errors.js");
const { message } = require("../core/messages.js");
const { JPEG_HEADER_RECORD_LIMIT, INSPECTION_BUDGETS } = require("../core/limits.js");
const { pdfJpegFrameLength, pdfJpegFrame, isJpegFrame, supportedJpegCoding } = require("../core/raster-signatures.js");
const { jpegStreamEnd } = require("./jpeg-stream.js");

/* eslint-disable no-magic-numbers -- These widths, tags and marker values are defined by the respective file formats. */
function read(reader, offset, length) {
    const bytes = reader.read(offset, length);
    if (bytes.length !== length) { throw new OperationError(message("pictureStructureUnverified")); }
    return bytes;
}

function view(bytes) { return new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength); }
function tag(bytes) { return String.fromCharCode(...bytes); }

function readIndexTags(tags, little) {
    let count = 0, index = 0, size = 0;
    for (let entry = 0; entry + 12 <= tags.byteLength; entry += 12) {
        const id = tags.getUint16(entry, little);
        if (id === 0xb001 && tags.getUint16(entry + 2, little) === 4 && tags.getUint32(entry + 4, little) === 1) {
            count = tags.getUint32(entry + 8, little);
        }
        if (id === 0xb002 && tags.getUint16(entry + 2, little) === 7) {
            size = tags.getUint32(entry + 4, little);
            index = tags.getUint32(entry + 8, little);
        }
    }
    return { count, size, index };
}

function mpIndex(bytes) {
    const header = bytes.subarray(0, 8);
    if (header.length !== 8) { return null; }
    const fields = view(header);
    const little = fields.getUint16(0) === 0x4949;
    if ((!little && fields.getUint16(0) !== 0x4d4d) || fields.getUint16(2, little) !== 42) { return null; }
    const start = fields.getUint32(4, little);
    const directory = bytes.subarray(start, start + 2);
    if (start < 8 || directory.length !== 2) { return null; }
    const length = view(directory).getUint16(0, little) * 12;
    const directoryEnd = start + 2 + length;
    const tags = view(bytes.subarray(start + 2, directoryEnd));
    const { count, size, index } = readIndexTags(tags, little);
    if (count < 2 || size !== count * 16 || index < directoryEnd || index + size > bytes.length) { return null; }
    const pictures = view(bytes.subarray(index, index + size));
    return Array.from({ length: count }, (unused, picture) => {
        const entry = picture * 16;
        return { type: pictures.getUint32(entry, little) % 0x1000000, length: pictures.getUint32(entry + 4, little), offset: pictures.getUint32(entry + 8, little) };
    });
}

const JPEG_START = 0xffd8;
const JPEG_END = 0xffd9;
const WORD = 2;

function startsJpeg(reader, offset, length = WORD) {
    const marker = read(reader, offset, length);
    return marker.length === WORD && view(marker).getUint16(0) === JPEG_START;
}

function jpegRange(reader, offset, size, limit) {
    return size >= 4 && offset + size <= limit &&
        startsJpeg(reader, offset) &&
        view(read(reader, offset + size - WORD, WORD)).getUint16(0) === JPEG_END;
}

function indexedPictures(reader, bytes, { base, size, gainMap }) {
    const pictures = mpIndex(bytes);
    if (!pictures || pictures[0].offset !== 0) { return { kind: "malformed" }; }
    const extra = pictures.slice(1);
    // A JPEG metadata editor can leave the primary length stale. For a known
    // gain map, the auxiliary offset and independently scanned primary end agree.
    if (gainMap && extra.length === 1 && extra[0].type === 0) {
        const [{ offset, length }] = extra;
        const primaryEnd = base + offset;
        return primaryEnd + length === size && jpegRange(reader, 0, primaryEnd, size) &&
            jpegRange(reader, primaryEnd, length, size)
            ? { kind: "auxiliary", count: 1, primaryEnd } : { kind: "malformed" };
    }
    let end = 0;
    for (const [index, picture] of pictures.entries()) {
        const start = index === 0 ? 0 : base + picture.offset;
        if (start < end || !jpegRange(reader, start, picture.length, size)) { return { kind: "malformed" }; }
        end = start + picture.length;
    }
    if (end !== size) { return { kind: "ambiguous" }; }
    const thumbnails = extra.filter(({ type }) => [0x010001, 0x010002].includes(type)).length;
    const count = pictures.length - thumbnails;
    return { kind: count > 1 ? "multiple" : "auxiliary", count, primaryEnd: pictures[0].length };
}

function jpegFrame(reader, offset, marker, length) {
    if (length < 8) { return { kind: "malformed" }; }
    const [depth] = read(reader, offset + 4, 1);
    if (!supportedJpegCoding(marker, depth)) { return { kind: "unsupported-jpeg-coding" }; }
    return pdfJpegFrame(read(reader, offset + 4, pdfJpegFrameLength(marker, length)));
}

function jpegSegment(reader, offset, marker, size) {
    if ([0, 0xd8, 0xd9].includes(marker)) { return null; }
    const length = view(read(reader, offset + WORD, WORD)).getUint16(0);
    const end = offset + WORD + length;
    if (length < WORD || end >= size) { return null; }
    const mpf = marker === 0xe2 && length >= 6 && tag(read(reader, offset + 4, 4)) === "MPF\0";
    return { end, mpf, frame: isJpegFrame(marker) ? jpegFrame(reader, offset, marker, length) : null };
}

async function qualifyJpegScan(reader, { offset, size, gainMap, index, frame }) {
    if (index && index.kind !== "auxiliary") { return index; }
    const limit = index?.primaryEnd ?? size;
    const end = await jpegStreamEnd(reader, offset, limit);
    if (end === null) { return { kind: "malformed" }; }
    if (typeof end !== "number") { return end; }
    if (index ? end !== limit : gainMap) { return { kind: "ambiguous" }; }
    return { kind: index ? "auxiliary" : "still", count: 1, ...(frame ? { frame } : {}),
        ...(end === limit ? {} : { primaryEnd: end }) };
}

function jpegPictures(reader, size, { gainMap, beforeHeader }) {
    if (!startsJpeg(reader, 0, Math.min(size, WORD))) { return { kind: "malformed" }; }
    let frame = null, index = null;
    let offset = WORD;
    for (let marker = 0; marker < JPEG_HEADER_RECORD_LIMIT; marker += 1) {
        const pair = read(reader, offset, Math.min(size - offset, WORD));
        if (pair[0] !== 0xff || pair.length !== WORD) { return { kind: "malformed" }; }
        if (pair[1] === 0xff) { offset += 1; }
        else {
            const segment = jpegSegment(reader, offset, pair[1], size);
            if (!segment) { return { kind: "malformed" }; }
            if (pair[1] === 0xda) { return qualifyJpegScan(reader, { offset, size, gainMap, index, frame }); }
            if (segment.frame?.kind) { return segment.frame; }
            frame ??= segment.frame;
            if (segment.mpf) {
                if (index) { return { kind: "ambiguous" }; }
                const base = offset + 8;
                index = beforeHeader ? { kind: "header-required" }
                    : indexedPictures(reader, read(reader, base, segment.end - base), { base, size, gainMap });
            }
            offset = segment.end;
        }
    }
    return { kind: "budget", code: "jpeg-header-budget" };
}

function webpHeader(header, size) {
    return tag(header.subarray(0, 4)) === "RIFF" && tag(header.subarray(8)) === "WEBP" && view(header).getUint32(4, true) + 8 === size;
}

function webpPictures(reader, size, pages) {
    const header = read(reader, 0, 12);
    if (!webpHeader(header, size)) {
        return { kind: "malformed" };
    }
    let animated = false, frames = 0, offset = 12, still = 0;
    for (let index = 0; index < INSPECTION_BUDGETS["webp-chunk-budget"] && offset < size; index += 1) {
        const chunk = read(reader, offset, 8);
        const type = tag(chunk.subarray(0, 4));
        const length = view(chunk).getUint32(4, true);
        offset += 8 + length + length % 2;
        if (type === "ANIM") { animated = true; }
        if (type === "ANMF") { frames += 1; }
        if (type === "VP8 " || type === "VP8L") { still += 1; }
    }
    if (offset > size) { return { kind: "malformed" }; }
    if (offset < size) { return { kind: "budget", code: "webp-chunk-budget" }; }
    if (animated && still === 0 && frames > 0 && (pages === undefined || pages === frames)) {
        return { kind: "sequence", count: frames };
    }
    return still === 1 && frames === 0 && !animated && (pages === undefined || pages === 1)
        ? { kind: "still", count: 1 } : { kind: "ambiguous" };
}

function heifPictures(reader, size, { pages, beforeHeader }) {
    let fileType = false, metadata = false, offset = 0;
    for (let index = 0; index < INSPECTION_BUDGETS["heif-box-budget"] && offset < size; index += 1) {
        const header = read(reader, offset, 8);
        const type = tag(header.subarray(4));
        const length = view(header).getUint32(0);
        const span = length === 1 ? Number(view(read(reader, offset + 8, 8)).getBigUint64(0)) : length || size - offset;
        if (span < (length === 1 ? 16 : 8) || span > size - offset) { return { kind: "malformed" }; }
        if (type === "moov") { return { kind: "sequence", count: pages > 1 ? pages : null }; }
        // libheif can select a mini box ahead of the ordinary metadata layout.
        if (type === "mini") { return { kind: "ambiguous" }; }
        if (type === "ftyp") { fileType = true; }
        if (type === "meta") { metadata = true; }
        offset += span;
    }
    if (offset < size) { return { kind: "budget", code: "heif-box-budget" }; }
    if (!metadata || !fileType) { return { kind: beforeHeader ? "malformed" : "ambiguous" }; }
    if (beforeHeader) { return { kind: "header-required" }; }
    return pages ? { kind: pages === 1 ? "still" : "multiple", count: pages } : { kind: "ambiguous" };
}

function tiffHeader(reader, size) {
    const signature = view(read(reader, 0, Math.min(size, 4)));
    if (signature.byteLength !== 4) { return { kind: "malformed" }; }
    const littleEndian = signature.getUint8(0) === 0x49;
    const big = signature.getUint16(2, littleEndian) === 43;
    const headerBytes = big ? 16 : 8;
    const directoryFields = big ? 16 : 6;
    const latest = size - directoryFields;
    if (latest < headerBytes) { return { kind: "malformed" }; }
    const header = view(read(reader, 0, headerBytes));
    const offset = big ? Number(header.getBigUint64(8, littleEndian)) : header.getUint32(4, littleEndian);
    return { kind: offset >= headerBytes && offset <= latest ? "header-required" : "malformed" };
}

/** Combine native format structure with the loader's independently reported picture count. */
function pictureFacts(reader, size, { format, pages, gainMap, beforeHeader }) {
    if (!Number.isSafeInteger(size) || size < 0 || pages === 0) { return { kind: "malformed" }; }
    if (format === "JPEG") { return jpegPictures(reader, size, { gainMap, beforeHeader }); }
    if (format === "WebP") { return webpPictures(reader, size, pages); }
    if (format === "HEIF") { return heifPictures(reader, size, { pages, beforeHeader }); }
    // TIFF's native loader supplies the directory count for this input.
    if (format === "TIFF") {
        if (beforeHeader) { return tiffHeader(reader, size); }
        if (pages) { return { kind: pages === 1 ? "still" : "multiple", count: pages }; }
    }
    return { kind: "ambiguous" };
}
/* eslint-enable no-magic-numbers */

module.exports = { pictureFacts };
