"use strict";

const { Buffer } = require("node:buffer");
const fs = require("node:fs");
const path = require("node:path");

function damagedSamples(folder) {
    const samples = {
        "cut.png": "89504e470d0a1a0a0000000d49484452",
        "cut.tif": "49492a00082400000000000000000000",
        "cut.jpg": "ffd8ffe100bc45786966000049492a00",
        "cut.webp": "524946460c0100005745425056503858"
    };
    const files = Object.fromEntries(Object.entries(samples).map(([name, hex]) => [path.join(folder, name), Buffer.from(hex, "hex")]));
    files[path.join(folder, "text.png")] = Buffer.from("synthetic plain text\n");
    for (const [file, contents] of Object.entries(files)) { fs.writeFileSync(file, contents); }
    return files;
}

// A little-endian grayscale TIFF with one 16×16 Deflate-compressed strip.
function deflateTiff(strip) {
    const long = 4, short = 3;
    const stripOffsets = 273;
    const entries = [
        // ImageWidth, ImageLength, BitsPerSample and Compression (Deflate).
        [256, long, 16], [257, long, 16], [258, short, 8], [259, short, 8],
        // PhotometricInterpretation (black is zero), StripOffsets and SamplesPerPixel.
        [262, short, 1], [stripOffsets, long, 0], [277, short, 1],
        // RowsPerStrip and StripByteCounts.
        [278, long, 16], [279, long, strip.length]
    ];
    const directory = 8;
    const entrySize = 12;
    const header = Buffer.alloc(directory + 2 + entries.length * entrySize + 4);
    header.write("II");
    header.writeUInt16LE(42, 2);
    header.writeUInt32LE(directory, 4);
    header.writeUInt16LE(entries.length, directory);
    entries.forEach(([tag, type, value], index) => {
        const offset = directory + 2 + entrySize * index;
        header.writeUInt16LE(tag, offset);
        header.writeUInt16LE(type, offset + 2);
        header.writeUInt32LE(1, offset + 4);
        header.writeUInt32LE(tag === stripOffsets ? header.length : value, offset + 8);
    });
    return Buffer.concat([header, strip]);
}

if (require.main === module) { damagedSamples(process.argv[2]); }
module.exports = { damagedSamples, deflateTiff };
