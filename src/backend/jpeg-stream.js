"use strict";

const { INSPECTION_BUDGETS } = require("../core/limits.js");

const MARKER_PREFIX = 0xff;
const ESCAPED_PREFIX = 0;
const FIRST_RESTART = 0xd0;
const LAST_RESTART = 0xd7;
const END_OF_IMAGE = 0xd9;
const START_OF_SCAN = 0xda;
const DEFINE_LINES = 0xdc;
const MARKER_SIZE = 2;
const READ_BLOCK = 65536;
const MAX_SEGMENTS = INSPECTION_BUDGETS["jpeg-scan-budget"];

function isScanMarker(marker) {
    return marker !== ESCAPED_PREFIX && (marker < FIRST_RESTART || marker > LAST_RESTART);
}

/** Find an unescaped marker in entropy data, retaining a prefix across reads. */
async function nextScanMarker(read, offset, end) {
    let prefix = false;
    for (let position = offset; position < end;) {
        const length = Math.min(READ_BLOCK, end - position);
        const block = await read(position, length);
        if (block.length !== length) { return null; }
        for (let cursor = 0; cursor < block.length; cursor += 1) {
            const index = prefix ? cursor : block.indexOf(MARKER_PREFIX, cursor);
            if (index === -1) { break; }
            const marker = block[index];
            if (prefix && marker !== MARKER_PREFIX && isScanMarker(marker)) {
                return { marker, offset: position + index - 1 };
            }
            cursor = index;
            prefix = marker === MARKER_PREFIX;
        }
        position += length;
    }
    return null;
}

function nextHeaderMarker(read, start, limit) {
    const lastMarker = limit - MARKER_SIZE;
    const fillLimit = Math.min(start + INSPECTION_BUDGETS["jpeg-fill-budget"], lastMarker);
    for (let offset = start; offset <= fillLimit; offset += 1) {
        const [prefix, marker] = read(offset, MARKER_SIZE);
        if (prefix !== MARKER_PREFIX) { return null; }
        if (marker !== MARKER_PREFIX) { return { marker, offset }; }
    }
    return fillLimit < lastMarker ? { kind: "budget", code: "jpeg-fill-budget" } : null;
}

/** Start at the first scan. libvips separately validates the pixels. */
async function jpegStreamEnd({ read, scan }, start, limit, observeMarker) {
    let marker = START_OF_SCAN, offset = start;
    for (let segments = 0; segments < MAX_SEGMENTS; segments += 1) {
        const lengthOffset = offset + MARKER_SIZE;
        if (marker === END_OF_IMAGE) { return lengthOffset; }
        const remaining = limit - lengthOffset;
        if (remaining < MARKER_SIZE) { return null; }
        const bytes = read(lengthOffset, MARKER_SIZE);
        if (bytes.length !== MARKER_SIZE) { return null; }
        const length = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint16(0);
        if (length < MARKER_SIZE || length > remaining ||
            observeMarker?.(marker, offset, length) === false) { return null; }
        offset = lengthOffset + length;
        if (marker === START_OF_SCAN || marker === DEFINE_LINES) {
            const next = await nextScanMarker(scan, offset, limit);
            if (!next) { return null; }
            ({ marker, offset } = next);
        } else {
            const next = nextHeaderMarker(read, offset, limit);
            if (!next || next.kind === "budget") { return next; }
            ({ marker, offset } = next);
        }
    }
    return { kind: "budget", code: "jpeg-scan-budget" };
}

module.exports = { jpegStreamEnd };
