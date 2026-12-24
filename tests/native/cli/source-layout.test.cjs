"use strict";

const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const { Buffer } = require("node:buffer");
const { deflateSync } = require("node:zlib");
const { area, convert, qpdf, pdfObjects, objectStream, point, ushortSamples, chunk } = require("../../integration/lib/pdf-fixtures.cjs");

const source = (file) => path.resolve(__dirname, "../../integration/fixtures/source-structure", file);

function matteSamples(depth) {
    const maximum = depth === 8 ? 255 : 65535;
    const alpha = Math.ceil(maximum / 2);
    const matte = [Math.round(maximum * 128 / 255), Math.round(maximum * 128 / 255), maximum];
    const solid = [maximum, 0, 0];
    const blended = solid.map((sample, channel) => Math.floor((sample * alpha + matte[channel] * (maximum - alpha)) / maximum));
    return [...matte, ...blended, ...solid];
}

test("TIFF associated and straight alpha produce the same independently predicted RGB matte", (context) => {
    const folder = area(context);
    const output = path.join(folder, "tiff-mattes.pdf");
    const depths = [8, 8, 16, 16];
    const inputs = depths.map((depth, index) => source(`${index % 2 === 0 ? "associated" : "straight"}${depth}.tiff`));
    convert(output, inputs, ["--order", "given", "--background", "#8080FF"]);
    qpdf("--check", output);
    const { images } = pdfObjects(output);
    assert.equal(images.length, 4);
    for (const [index, image] of images.entries()) {
        const depth = depths[index];
        const pixels = objectStream(output, image);
        assert.deepEqual(depth === 8 ? [...pixels] : ushortSamples(pixels), matteSamples(depth), inputs[index]);
    }
});

test("real four-component Adobe CMYK and YCCK JPEGs treat K as ink", (context) => {
    const folder = area(context);
    const output = path.join(folder, "separations.pdf");
    convert(output, ["cmyk.jpg", "ycck.jpg"].map(source), ["--order", "given", "--image-metadata", "preserve",
        "--background", "#FFFFFF", "--quality", "100"]);
    qpdf("--check", output);
    const { images } = pdfObjects(output);
    assert.equal(images.length, 2);
    // Device CMYK rendering varies by profile. Red dominance and a dark
    // K-only patch distinguish actual separations from alpha or RGB channels.
    for (const id of images) {
        const image = path.join(folder, `${id}.jpg`);
        fs.writeFileSync(image, objectStream(output, id, false));
        const [red, green, blue] = point(image, 4, 4);
        assert.ok(red > 185 && red - Math.max(green, blue) > 130, `${image}: ${red},${green},${blue}`);
        assert.ok(point(image, 28, 4).every((sample) => sample < 80), image);
    }
});

test("finite float scRGB TIFF samples get the sRGB transfer before 8-bit encoding", (context) => {
    const folder = area(context);
    const seed = path.join(folder, "seed.v");
    const raster = path.join(folder, "raster.v");
    const input = path.join(folder, "linear.tiff");
    const output = path.join(folder, "linear.pdf");
    execFileSync("vips", ["black", seed, "2", "1", "--bands", "3"]);
    execFileSync("vips", ["linear", seed, raster, "0 0 0", "0.25 0.5 0.75"]);
    execFileSync("vips", ["copy", raster, input, "--interpretation=scrgb"]);
    convert(output, [input]);
    const [image] = pdfObjects(output).images;
    assert.match(qpdf(`--show-object=${image}`, output).toString(), /\/ColorSpace \[ \/ICCBased 3 0 R \]/u);
    const expected = [0.25, 0.5, 0.75].map((linear) => Math.round(255 * (1.055 * linear ** (1 / 2.4) - 0.055)));
    const actual = [...objectStream(output, image)];
    assert.equal(actual.length, 6);
    // Allow a one-code quantization difference from the native transfer lookup.
    assert.ok(actual.every((sample, index) => Math.abs(sample - expected[index % 3]) <= 1), `${actual} versus ${expected}`);
});

test("indexed PNG transparency uses palette entries and the chosen matte", (context) => {
    const folder = area(context);
    const input = path.join(folder, "palette.png");
    const output = path.join(folder, "palette.pdf");
    const png = Buffer.concat([Buffer.from("89504e470d0a1a0a", "hex"),
        chunk("IHDR", Buffer.from("00000002000000010803000000", "hex")),
        chunk("PLTE", Buffer.from([255, 0, 0, 0, 0, 255])),
        chunk("tRNS", Buffer.from([255, 0])),
        chunk("IDAT", deflateSync(Buffer.from([0, 0, 1]))),
        chunk("IEND", Buffer.alloc(0))]);
    fs.writeFileSync(input, png);
    convert(output, [input], ["--background", "#00FF00"]);
    const [image] = pdfObjects(output).images;
    assert.deepEqual([...objectStream(output, image)], [255, 0, 0, 0, 255, 0]);
});

test("AVIF container rotation takes effect once despite a contrary EXIF mirror", { skip: process.platform === "win32" }, (context) => {
    const folder = area(context);
    const output = path.join(folder, "rotated.pdf");
    convert(output, [source("container-rotation.avif")], ["--orientation", "Auto"]);
    qpdf("--check", output);
    const [image] = pdfObjects(output).images;
    const description = qpdf(`--show-object=${image}`, output).toString();
    assert.match(description, /\/Height 80\b/u);
    assert.match(description, /\/Width 60\b/u);
    execFileSync("pdfimages", [output, output]);
    const extracted = `${output}-000.ppm`;
    const corners = [[8, 8], [51, 8], [8, 71], [51, 71]];
    const expected = [[20, 20, 240], [240, 20, 20], [240, 240, 20], [20, 240, 20]];
    for (const [index, [column, row]] of corners.entries()) {
        assert.ok(point(extracted, column, row).every((sample, channel) => Math.abs(sample - expected[index][channel]) <= 20),
            `container orientation corner ${index}`);
    }
});
