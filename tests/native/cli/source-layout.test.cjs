"use strict";

const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
const path = require("node:path");
const test = require("node:test");
const { area, convert, qpdf, pdfObjects, objectStream, point, ushortSamples } = require("../../integration/lib/pdf-fixtures.cjs");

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
    execFileSync("pdfimages", ["-j", output, output]);
    // Device CMYK rendering varies by profile. Red dominance and a dark
    // K-only patch distinguish actual separations from alpha or RGB channels.
    for (const suffix of ["000", "001"]) {
        const image = `${output}-${suffix}.jpg`;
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
    assert.deepEqual([...objectStream(output, image)], [...expected, ...expected]);
});
