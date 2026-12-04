"use strict";

const { OperationError } = require("../core/errors.js");
const { message } = require("../core/messages.js");
const { utf8Length } = require("../core/utf8.js");

const FRAME_BYTES = 1048576;
const CHUNK_UNITS = 131072;
const MESSAGE_UNITS = 33554432;
const CHUNK_PREFIX = '{"chunk":';
const MULTIBYTE = /[^\p{ASCII}]/gu;

function frameError(id = "engineFrameTooLarge") { return new OperationError(message(id)); }

function fitsFrame(line) {
    // ASCII contributes one byte per unit. Count only the extra bytes.
    let bytes = line.length;
    for (const [character] of line.matchAll(MULTIBYTE)) {
        bytes += utf8Length(character) - character.length;
    }
    return bytes <= FRAME_BYTES;
}

function chunkFrame(line, offset) {
    return `${JSON.stringify({ chunk: line.slice(offset, offset + CHUNK_UNITS), more: offset + CHUNK_UNITS < line.length })}\n`;
}

function* continuedFrames(line) {
    for (let offset = CHUNK_UNITS; offset < line.length; offset += CHUNK_UNITS) { yield chunkFrame(line, offset); }
}

function engineFrames(line) {
    if (fitsFrame(line.slice(0, -1))) { return { first: line, remaining: [] }; }
    if (line.length > MESSAGE_UNITS) { throw frameError(); }
    // JSON can expand each sliced UTF-16 unit to six ASCII bytes, including
    // a surrogate pair split across frames. Joining restores the original text.
    return { first: chunkFrame(line, 0), remaining: continuedFrames(line) };
}

function chunkFrom(line) {
    try { return JSON.parse(line); }
    catch { throw frameError("engineMessageNotJson"); }
}

function engineFrameReader() {
    const chunks = [];
    let units = 0;
    return {
        get incomplete() { return chunks.length !== 0; },
        accept(line) {
            if (!fitsFrame(line)) { throw frameError(); }
            if (!line.startsWith(CHUNK_PREFIX)) {
                if (chunks.length !== 0) { throw frameError("engineMessageIncomplete"); }
                return line;
            }
            const { chunk, more } = chunkFrom(line);
            if (typeof chunk !== "string" || chunk.length === 0 || chunk.length > CHUNK_UNITS || typeof more !== "boolean" ||
                (more && chunk.length !== CHUNK_UNITS)) {
                throw frameError("engineMessageOrder");
            }
            units += chunk.length;
            if (units > MESSAGE_UNITS) { throw frameError(); }
            chunks.push(chunk);
            if (more) { return null; }
            const complete = chunks.join("");
            chunks.length = 0;
            units = 0;
            if (!complete.endsWith("\n")) { throw frameError("engineMessageIncomplete"); }
            return complete.slice(0, -1);
        }
    };
}

module.exports = { FRAME_BYTES, fitsFrame, frameError, engineFrames, engineFrameReader };
