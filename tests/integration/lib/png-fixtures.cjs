"use strict";
const { Buffer } = require("node:buffer");
const { crc32, deflateSync } = require("node:zlib");

const signature = Buffer.from("89504e470d0a1a0a", "hex");
const header = Buffer.from("00000001000000010802000000", "hex");
const rgb = Buffer.from("789c63500eef040001a40104", "hex");

function word(value) {
    const bytes = Buffer.alloc(4);
    bytes.writeUInt32BE(value);
    return bytes;
}

function chunk(type, data = Buffer.alloc(0)) {
    const content = Buffer.concat([Buffer.from(type), data]);
    return Buffer.concat([word(data.length), content, word(crc32(content))]);
}

function control(sequence) {
    return chunk("fcTL", Buffer.concat([word(sequence), word(1), word(1), word(0), word(0), Buffer.from([0, 1, 0, 10, 0, 0])]));
}

function animation(frames) { return chunk("acTL", Buffer.concat([word(frames), word(0)])); }

function image(...chunks) {
    return Buffer.concat([signature, chunk("IHDR", header), ...chunks, chunk("IEND")]);
}

function pngFixtures() {
    const staticData = chunk("IDAT", rgb);
    const frame = (sequence) => chunk("fdAT", Buffer.concat([word(sequence), rgb]));
    const badCount = animation(1);
    // Alter the stored metadata CRC while preserving the still image bytes.
    badCount[badCount.length - 1] += 1;
    return {
        still: image(staticData),
        oneFrame: image(animation(1), control(0), staticData),
        twoFrames: image(animation(2), control(0), staticData, control(1), frame(2)),
        separateDefault: image(animation(1), staticData, control(0), frame(1)),
        malformed: image(badCount, staticData)
    };
}

function pngWithHeaderFields(fields, { includePalette = true } = {}) {
    const changed = Buffer.from(header);
    changed.set(fields, 8);
    const [depth, color] = fields;
    const palette = color === 3 && includePalette ? [chunk("PLTE", Buffer.alloc(3))] : [];
    const channels = { 2: 3, 4: 2, 6: 4 }[color] ?? 1;
    const row = Buffer.alloc(1 + Math.ceil(depth * channels / 8));
    return Buffer.concat([signature, chunk("IHDR", changed), ...palette,
        chunk("IDAT", deflateSync(row)), chunk("IEND")]);
}

function pngWithExtraChunk(type, data) {
    return image(chunk(type, data), chunk("IDAT", rgb));
}

// Both depths store an opaque and a transparent grayscale pixel.
function grayAlphaPng(depth) {
    const grayHeader = Buffer.concat([word(2), word(1), Buffer.from([depth, 4, 0, 0, 0])]);
    const samples = depth === 16 ? [0, 0xc8, 0xc8, 0xff, 0xff, 0x64, 0x64, 0, 0] : [0, 0xc8, 0xff, 0x64, 0];
    return Buffer.concat([signature, chunk("IHDR", grayHeader), chunk("IDAT", deflateSync(Buffer.from(samples))), chunk("IEND")]);
}

function rgb16Png(rows, colorChunks = []) {
    const width = rows[0].length / 3;
    const info = Buffer.concat([word(width), word(rows.length), Buffer.from([16, 2, 0, 0, 0])]);
    const pixels = Buffer.concat(rows.map((values) => {
        const row = Buffer.alloc(1 + values.length * 2);
        values.forEach((value, index) => row.writeUInt16BE(value, 1 + index * 2));
        return row;
    }));
    return Buffer.concat([signature, chunk("IHDR", info), ...colorChunks.map(([type, data]) => chunk(type, data)),
        chunk("IDAT", deflateSync(pixels)), chunk("IEND")]);
}

module.exports = { pngFixtures, grayAlphaPng, pngWithHeaderFields, pngWithExtraChunk, rgb16Png };
