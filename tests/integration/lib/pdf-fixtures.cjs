"use strict";

const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { Buffer } = require("node:buffer");
const { crc32, deflateSync } = require("node:zlib");

const cli = path.resolve(process.env.IFTP_TEST_CLI ?? "dist/Image-Files-to-PDF.cjs");

function convert(pdf, inputs, extra = []) {
    execFileSync(process.execPath, [cli, "convert", "--output", pdf, ...extra, ...inputs]);
}

function qpdf(...args) { return execFileSync("qpdf", args); }

function pdfObjects(file) {
    const { pages } = JSON.parse(qpdf("--json", file));
    return {
        images: pages.flatMap((page) => page.images.map((image) => image.object.split(" ")[0])),
        content: pages.flatMap((page) => page.contents.map((object) => object.split(" ")[0]))
    };
}

function objectStream(file, id, decoded = true) {
    return qpdf(`--show-object=${id}`, decoded ? "--filtered-stream-data" : "--raw-stream-data", file);
}

function chunk(type, data) {
    const body = Buffer.concat([Buffer.from(type), data]);
    const length = Buffer.alloc(4);
    const crc = Buffer.alloc(4);
    length.writeUInt32BE(data.length);
    crc.writeUInt32BE(crc32(body));
    return Buffer.concat([length, body, crc]);
}

function rasterFixture(file, channels, values, { depth = 8, width = 2, height = 1, colorChunks = [] } = {}) {
    const header = Buffer.alloc(13);
    header.writeUInt32BE(width);
    header.writeUInt32BE(height, 4);
    header[8] = depth;
    header[9] = [undefined, 0, 4, 2, 6][channels];
    const rowBytes = width * channels * (depth / 8);
    const pixels = Buffer.alloc(height * (rowBytes + 1));
    for (let index = 0; index < values.length; index += 1) {
        const stride = depth / 8;
        const offset = index * stride + Math.floor(index * stride / rowBytes) + 1;
        if (depth === 16) { pixels.writeUInt16BE(values[index], offset); }
        else { pixels[offset] = values[index]; }
    }
    fs.writeFileSync(file, Buffer.concat([Buffer.from("89504e470d0a1a0a", "hex"),
        chunk("IHDR", header), ...colorChunks, chunk("IDAT", deflateSync(pixels)), chunk("IEND", Buffer.alloc(0))]));
}

function point(file, horizontal, vertical = 0) {
    return execFileSync("vips", ["getpoint", file, String(horizontal), String(vertical)], { encoding: "utf8" }).trim().split(/\s+/u).map(Number);
}

function area(context) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "iftp-writer-"));
    context.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    return dir;
}

function ushortSamples(bytes) {
    assert.equal(bytes.length % 2, 0);
    return Array.from({ length: bytes.length / 2 }, (unused, index) => bytes.readUInt16BE(index * 2));
}

module.exports = { cli, area, convert, qpdf, pdfObjects, objectStream, chunk, rasterFixture, point, ushortSamples };
