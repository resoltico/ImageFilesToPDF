"use strict";
const { message } = require("./messages.js");
const { OperationError } = require("./errors.js");

const { INSPECTION_BUDGETS } = require("./limits.js");
const { PNG_SIGNATURE } = require("./raster-signatures.js");
const MAX_CHUNK_LENGTH = 0x7fffffff;
const MAX_CHUNKS = INSPECTION_BUDGETS["png-chunk-budget"];
const CHUNK_HEADER = 8;
const CRC_BYTES = 4;
const CONTROL_SIZE = { acTL: 8, cICP: 4, fcTL: 26, IEND: 0, IHDR: 13, sRGB: 1 };
const WORD = 4;
const IHDR_FORMAT_OFFSET = 8;
// The fixed RGB8 source and sRGB thumbnail use PNG's default non-interlaced RGB encoding.
// eslint-disable-next-line no-magic-numbers -- PNG §11.2.1 defines these IHDR field values.
const THUMBNAIL_FORMAT = [8, 2, 0, 0, 0];
const THUMBNAIL_CRITICAL_CHUNKS = ["IHDR", "IDAT", "IEND"];
const FRAME_FIELDS = { width: 4, height: 8, xOffset: 12, yOffset: 16, dispose: 24, blend: 25 };
const LAST_DISPOSE_OP = 2;
const CICP_TRANSFER = { srgb: 13, pq: 16, hlg: 18 };
// The HDR transform supports full-range RGB with these H.273 primaries.
const PRIMARIES = {
    bt709: 1, bt470m: 4, bt470bg: 5, bt601: 6, smpte240: 7, genericFilm: 8,
    bt2020: 9, dciP3: 11, displayP3: 12, ebu3213: 22
};
const SUPPORTED_HDR_PRIMARIES = new Set(Object.values(PRIMARIES));

function pngCicpValues(color) {
    const bytes = new Uint8Array(CONTROL_SIZE.cICP);
    new DataView(bytes.buffer).setUint32(0, color);
    return bytes;
}

function pngCicpKind(color) {
    if (color === undefined) { return "absent"; }
    const [primaries, transfer, matrix, fullRange] = pngCicpValues(color);
    const supported = matrix === 0 && fullRange === 1;
    if (transfer === CICP_TRANSFER.pq || transfer === CICP_TRANSFER.hlg) {
        return supported && SUPPORTED_HDR_PRIMARIES.has(primaries) ? "hdr" : "unsupported-hdr";
    }
    // The two sRGB-transfer SDR encodings qualified by the native pipeline.
    const sdrPrimaries = [PRIMARIES.bt709, PRIMARIES.displayP3];
    return supported && transfer === CICP_TRANSFER.srgb && sdrPrimaries.includes(primaries) ? "sdr" : "unknown";
}

function requirePng(ok) {
    if (!ok) { throw new OperationError(message("pngStructureUnverified"), { evidence: "damaged-source" }); }
}

function readAt(reader, size, position) {
    const data = reader.read(position, size);
    requirePng(data.length === size);
    return data;
}

function unsignedWord(data, offset) {
    return new DataView(data.buffer, data.byteOffset, data.byteLength).getUint32(offset);
}

function controlData(reader, offset, { header, length: size }, expected) {
    requirePng(size === expected);
    const frame = readAt(reader, size + CRC_BYTES, offset + CHUNK_HEADER);
    const data = frame.subarray(0, size);
    requirePng(reader.checksum(data, reader.checksum(header.subarray(CRC_BYTES))) === unsignedWord(frame, size));
    return data;
}

function completedFrame(state) {
    if (state.frames === 0) { return true; }
    return state.defaultFrame && state.frames === 1 ? state.imageData : state.frameData;
}

function frameControl(data, state) {
    const width = unsignedWord(data, FRAME_FIELDS.width);
    const height = unsignedWord(data, FRAME_FIELDS.height);
    const xOffset = unsignedWord(data, FRAME_FIELDS.xOffset);
    const yOffset = unsignedWord(data, FRAME_FIELDS.yOffset);
    requirePng(unsignedWord(data, 0) === state.sequence && width > 0 && height > 0 &&
        xOffset + width <= state.width && yOffset + height <= state.height && data[FRAME_FIELDS.dispose] <= LAST_DISPOSE_OP && data[FRAME_FIELDS.blend] <= 1);
    if (!state.idat) {
        requirePng(!state.defaultFrame && width === state.width && height === state.height);
        state.defaultFrame = true;
    }
    requirePng(completedFrame(state));
    state.frames += 1;
    state.sequence += 1;
    state.frameData = false;
}

function readChunk(reader, offset, fileSize, first) {
    requirePng(fileSize - offset >= CHUNK_HEADER + CRC_BYTES);
    const header = readAt(reader, CHUNK_HEADER, offset);
    const length = unsignedWord(header, 0);
    const type = String.fromCharCode(...header.subarray(WORD));
    const end = offset + CHUNK_HEADER + length + CRC_BYTES;
    requirePng(length <= MAX_CHUNK_LENGTH && end <= fileSize && !/[^A-Za-z]/u.test(type) && first === (type === "IHDR"));
    return { header, length, type, end };
}

function imageData(state, length) {
    requirePng(!state.endedIdat);
    state.idat = true;
    state.imageData ||= length > 0;
}

function animationData(reader, offset, state, length) {
    requirePng(state.frames > Number(state.defaultFrame) && length >= WORD &&
        unsignedWord(readAt(reader, WORD, offset + CHUNK_HEADER), 0) === state.sequence);
    state.sequence += 1;
    state.frameData ||= length > WORD;
}

function checkThumbnailChunk(reader, offset, chunk) {
    // Ancillary metadata such as iCCP is allowed. All chunks must have intact CRCs.
    requirePng(THUMBNAIL_CRITICAL_CHUNKS.includes(chunk.type) || /^[a-z]/u.test(chunk.type));
    const data = controlData(reader, offset, chunk, chunk.length);
    if (chunk.type === "IHDR") {
        requirePng(THUMBNAIL_FORMAT.every((value, index) => data[IHDR_FORMAT_OFFSET + index] === value));
    }
}

function observeColor({ type, length }, state, control) {
    if (type === "cICP") {
        requirePng(!state.idat && !state.palette && state.cicp === undefined);
        const data = control();
        const [, , matrix, range] = data;
        requirePng(matrix === 0 && range <= 1);
        state.cicp = unsignedWord(data, 0);
    } else if (type === "iCCP") {
        requirePng(!state.idat && !state.palette && !state.icc && length > 0);
        // The native loader validates and exposes the profile bytes; its tag
        // alone cannot establish whether an iCCP chunk was present.
        state.icc = true;
    } else if (type === "sRGB") {
        const lastRenderingIntent = 3;
        requirePng(!state.idat && !state.palette && !state.srgb && control()[0] <= lastRenderingIntent);
        state.srgb = true;
    }
}

function observeChunk(reader, offset, chunk, state) {
    const { length, type } = chunk;
    const control = () => controlData(reader, offset, chunk, CONTROL_SIZE[type]);
    if (state.idat && type !== "IDAT") { state.endedIdat = true; }
    if (type === "IHDR") {
        const data = control();
        state.width = unsignedWord(data, 0);
        state.height = unsignedWord(data, WORD);
        requirePng(state.width > 0 && state.height > 0);
    } else if (type === "acTL") {
        requirePng(!state.idat && state.declared === 0);
        state.declared = unsignedWord(control(), 0);
        requirePng(state.declared > 0 && state.declared <= MAX_CHUNKS);
    } else if (type === "fcTL") {
        requirePng(state.declared > state.frames);
        frameControl(control(), state);
    } else if (type === "PLTE") {
        state.palette = true;
    } else if (type === "IDAT") {
        imageData(state, length);
    } else if (type === "fdAT") {
        animationData(reader, offset, state, length);
    } else {
        observeColor(chunk, state, control);
    }
}

// Counts images using PNG §4.9 and §11.3.6. Native decoding checks pixel data.
function inspectPng(reader, fileSize, { thumbnail = false } = {}) {
    requirePng(Number.isSafeInteger(fileSize) && fileSize >= PNG_SIGNATURE.length &&
        readAt(reader, PNG_SIGNATURE.length, 0).every((byte, index) => byte === PNG_SIGNATURE[index]));
    const state = { idat: false, endedIdat: false, imageData: false, declared: 0, frames: 0, sequence: 0, defaultFrame: false };
    let offset = PNG_SIGNATURE.length;
    for (let index = 0; index < MAX_CHUNKS; index += 1) {
        const chunk = readChunk(reader, offset, fileSize, index === 0);
        if (thumbnail) { checkThumbnailChunk(reader, offset, chunk); }
        if (chunk.type === "IEND") {
            controlData(reader, offset, chunk, CONTROL_SIZE.IEND);
            requirePng(chunk.end === fileSize && state.imageData && state.frames === state.declared && completedFrame(state));
            if (thumbnail) { requirePng(state.width === 1 && state.height === 1); }
            const count = state.frames + Number(!state.defaultFrame);
            return { kind: state.declared > 0 ? "sequence" : "still", count,
                ...(state.cicp === undefined ? {} : { pngCicp: state.cicp }),
                ...(state.icc ? { pngIcc: true } : {}), ...(state.srgb ? { pngSrgb: true } : {}) };
        }
        observeChunk(reader, offset, chunk, state);
        offset = chunk.end;
    }
    return { kind: "budget", code: "png-chunk-budget" };
}
module.exports = { inspectPng, pngCicpValues, pngCicpKind };
