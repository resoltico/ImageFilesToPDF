"use strict";

const assert = require("node:assert/strict");
const { execFileSync, spawnSync } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const { Buffer } = require("node:buffer");
const { cli, area, convert, qpdf, pdfObjects, objectStream, chunk, rasterFixture, point, ushortSamples } = require("../../integration/lib/pdf-fixtures.cjs");

const CORNER_COLORS = [[240, 20, 20], [20, 240, 20], [20, 20, 240], [240, 240, 20]];

function quadrantJpeg(dir) {
    const values = [];
    for (let row = 0; row < 60; row += 1) {
        for (let column = 0; column < 80; column += 1) { values.push(...CORNER_COLORS[Number(column >= 40) + 2 * Number(row >= 30)]); }
    }
    const source = path.join(dir, "quadrants.png");
    rasterFixture(source, 3, values, { width: 80, height: 60 });
    const jpeg = path.join(dir, "quadrants.jpg");
    execFileSync("vips", ["jpegsave", source, jpeg, "--Q=98", "--keep=none"]);
    return jpeg;
}

function withExifOrientation(jpeg, orientation) {
    // APP1 carries a big-endian TIFF with one inline SHORT Orientation tag.
    const app1 = Buffer.from("ffe100224578696600004d4d002a00000008000101120003000000010000000000000000", "hex");
    app1.writeUInt16BE(orientation, 28);
    return Buffer.concat([jpeg.subarray(0, 2), app1, jpeg.subarray(2)]);
}

test("all eight JPEG orientations keep independently expected corner permutations", (context) => {
    const dir = area(context);
    const jpeg = fs.readFileSync(quadrantJpeg(dir));
    const expected = ["0123", "1032", "3210", "2301", "0213", "2031", "3120", "1302"];
    const inputs = expected.map((unused, index) => {
        const file = path.join(dir, `orientation-${index + 1}.jpg`);
        fs.writeFileSync(file, withExifOrientation(jpeg, index + 1));
        return file;
    });
    const originals = inputs.map((file) => fs.readFileSync(file));
    const pdf = path.join(dir, "orientation.pdf");
    convert(pdf, inputs, ["--order", "given", "--resolution-limit", "72", "--quality", "98"]);
    qpdf("--check", pdf);
    const { images } = pdfObjects(pdf);
    assert.equal(images.length, expected.length);
    for (const [index, corners] of expected.entries()) {
        const extracted = `${pdf}-${String(index).padStart(3, "0")}.jpg`;
        fs.writeFileSync(extracted, objectStream(pdf, images[index], false));
        const dimensions = ["width", "height"].map((field) => Number(execFileSync("vipsheader", ["-f", field, extracted])));
        assert.deepEqual(dimensions, index < 4 ? [80, 60] : [60, 80]);
        const [width, height] = dimensions;
        const points = [[8, 8], [width - 9, 8], [8, height - 9], [width - 9, height - 9]];
        for (const [[column, row], color] of points.map((coordinates, corner) => [coordinates, Number(corners[corner])])) {
            assert.ok(point(extracted, column, row).every((sample, channel) => Math.abs(sample - CORNER_COLORS[color][channel]) <= 9),
                `orientation ${index + 1}, corner ${column},${row}`);
        }
        assert.deepEqual(fs.readFileSync(inputs[index]), originals[index]);
    }
});

test("auto paper geometry and actual scale match the closed PDF, and fill embeds only the crop", (context) => {
    const dir = area(context);
    const inputs = [path.join(dir, "portrait.png"), path.join(dir, "landscape.png")];
    rasterFixture(inputs[0], 3, Array(12).fill(127), { width: 2, height: 2 });
    const croppedInput = [[255, 0, 0], [0, 255, 0], [0, 0, 255], [255, 255, 0]];
    rasterFixture(inputs[1], 3, [...croppedInput, ...croppedInput].flat(), { width: 4, height: 2 });
    const pdf = path.join(dir, "actual.pdf");
    const request = { schemaVersion: 3, contract: "image-files-to-pdf/request/page-layout", inputs,
        destination: { kind: "file", path: pdf }, settings: { paperSize: "Legal", orientation: "Auto", fitMode: "actual-size", physicalPpi: 144 }, order: "given" };
    const result = spawnSync(process.execPath, [cli, "machine", "convert", "--request", "-"],
        { input: JSON.stringify(request), encoding: "utf8", timeout: 30000 });
    assert.equal(result.status, 0, result.stdout + result.stderr);
    const receipt = JSON.parse(result.stdout);
    const { content } = pdfObjects(pdf);
    const [first, second] = content.map((id) => objectStream(pdf, id).toString());
    assert.match(first, /0 0 612 1008 re f/u);
    assert.match(second, /0 0 1008 612 re f/u);
    assert.match(second, /2 0 0 1 503 305\.5 cm/u);
    const [firstPage, secondPage] = receipt.documents[0].pageFacts;
    assert.deepEqual(firstPage.placement, { pageWidth: 612, pageHeight: 1008, width: 1, height: 1, left: 305.5, bottom: 503.5 });
    assert.deepEqual(secondPage.effectivePpi, { horizontal: 144, vertical: 144 });
    assert.deepEqual(secondPage.samplingBounds, { width: 4, height: 2 });
    assert.deepEqual([secondPage.sourceIndex, secondPage.width, secondPage.height], [1, 4, 2]);
    assert.equal(receipt.provenance.tools.length, 2);
    const fill = path.join(dir, "fill.pdf");
    convert(fill, [inputs[1]], ["--paper-size", "Custom", "--custom-width-mm", "50.000",
        "--custom-height-mm", "50", "--fit-mode", "fill-crop"]);
    const [id] = pdfObjects(fill).images;
    assert.deepEqual([...objectStream(fill, id)], [...croppedInput[1], ...croppedInput[2], ...croppedInput[1], ...croppedInput[2]]);
});

test("fill rounds a half tie up, discards the excess on the right, and keeps a one-sample crop", (context) => {
    const dir = area(context);
    const input = path.join(dir, "stripes.png");
    const columns = [[255, 0, 0], [0, 255, 0], [0, 0, 255], [0, 255, 255], [255, 255, 0], [255, 0, 255]];
    rasterFixture(input, 3, [...columns, ...columns].flat(), { width: 6, height: 2 });
    const rounded = path.join(dir, "rounded.pdf");
    convert(rounded, [input], ["--fit-mode", "fill-crop", "--orientation", "Landscape", "--paper-size", "Custom",
        "--custom-width-mm", "125", "--custom-height-mm", "100"]);
    qpdf("--check", rounded);
    const [roundedImage] = pdfObjects(rounded).images;
    assert.deepEqual([...objectStream(rounded, roundedImage)], [...columns.slice(1, 4), ...columns.slice(1, 4)].flat());
    if (process.platform === "win32") {
        context.diagnostic("Page rendering requires Poppler; the Windows lane checks the extracted crop.");
    } else {
        const rendered = path.join(dir, "rounded-page");
        execFileSync("pdftoppm", ["-r", "72", "-singlefile", rounded, rendered]);
        for (const [index, column] of [59, 177, 295].entries()) {
            assert.deepEqual(point(`${rendered}.ppm`, column, 140), columns[index + 1]);
        }
    }
    const thin = path.join(dir, "thin.pdf");
    convert(thin, [input], ["--fit-mode", "fill-crop", "--paper-size", "Custom", "--custom-width-mm", "25", "--custom-height-mm", "1000"]);
    qpdf("--check", thin);
    const [thinImage] = pdfObjects(thin).images;
    assert.deepEqual([...objectStream(thin, thinImage)], [...columns[2], ...columns[2]]);
});

test("actual size refuses an oversized placement before writing and does not silently shrink it", (context) => {
    const dir = area(context);
    const input = path.join(dir, "over.png");
    rasterFixture(input, 3, [], { width: 72, height: 10 });
    const pdf = path.join(dir, "oversized.pdf");
    const request = { schemaVersion: 3, contract: "image-files-to-pdf/request/page-layout", inputs: [input],
        destination: { kind: "file", path: pdf },
        settings: { paperSize: "Custom", customWidthMicrometres: 25000, customHeightMicrometres: 25000, fitMode: "actual-size", physicalPpi: 72 } };
    for (const operation of ["plan", "convert"]) {
        const run = spawnSync(process.execPath, [cli, "machine", operation, "--request", "-"],
            { input: JSON.stringify(request), encoding: "utf8", timeout: 30000 });
        assert.equal(run.status, 1, run.stdout + run.stderr);
        const [issue] = JSON.parse(run.stdout).issues;
        assert.deepEqual([issue.code, issue.stage], ["actual-size-oversized", "planning"]);
        assert.ok(!fs.existsSync(pdf));
    }
});

test("exact Actual Size fit reaches the closed PDF with a zero inset", (context) => {
    const dir = area(context);
    const input = path.join(dir, "exact.png");
    rasterFixture(input, 3, Array(369 * 3).fill(96), { width: 369, height: 1 });
    const pdf = path.join(dir, "exact.pdf");
    const request = { schemaVersion: 3, contract: "image-files-to-pdf/request/page-layout", inputs: [input],
        destination: { kind: "file", path: pdf },
        settings: { paperSize: "Custom", customWidthMicrometres: 26035, customHeightMicrometres: 30000,
            fitMode: "actual-size", physicalPpi: 360, resolutionLimit: 360 } };
    for (const operation of ["plan", "convert"]) {
        const result = spawnSync(process.execPath, [cli, "machine", operation, "--request", "-"],
            { input: JSON.stringify(request), encoding: "utf8", timeout: 30000 });
        assert.equal(result.status, 0, result.stdout + result.stderr);
        assert.equal(fs.existsSync(pdf), operation === "convert");
        if (operation === "convert") {
            const [page] = JSON.parse(result.stdout).documents[0].pageFacts;
            assert.deepEqual([page.placement.pageWidth, page.placement.width, page.placement.left, page.width], [73.8, 73.8, 0, 369]);
        }
    }
    qpdf("--check", pdf);
    const [content] = pdfObjects(pdf).content;
    assert.match(objectStream(pdf, content).toString(), /\n73\.8 0 0 0\.2 0 [\d.]+ cm\n/u);
});

function checkGrayProfile(pdf) {
    assert.doesNotMatch(qpdf("--show-object=1", pdf).toString(), /\/OutputIntents/u);
    assert.match(qpdf("--show-object=4", pdf).toString(), /\/Alternate \/DeviceGray .*\/N 1/u);
    const profile = objectStream(pdf, 4);
    assert.equal(profile.toString("ascii", 16, 20), "GRAY");
    const curve = profile.indexOf("para");
    assert.ok(curve > 0);
    assert.equal(profile.readUInt16BE(curve + 8), 3, "ICC parametric curve type for sRGB");
    const parameters = Array.from({ length: 5 }, (unused, index) => profile.readInt32BE(curve + 12 + index * 4) / 65536);
    for (const [index, expected] of [2.4, 1 / 1.055, 0.055 / 1.055, 1 / 12.92, 0.04045].entries()) {
        assert.ok(Math.abs(parameters[index] - expected) < 1 / 65536, `ICC curve parameter ${index}`);
    }
}

function checkGrayRender(dir, pdf, context) {
    if (process.platform === "win32") {
        context.diagnostic("Color-managed rendering requires Poppler; the Windows lane checks the profile and stream samples.");
        return;
    }
    const rendered = path.join(dir, "gray-first");
    execFileSync("pdftoppm", ["-f", "1", "-l", "1", "-r", "72", "-singlefile", pdf, rendered]);
    const pixels = [100, 300, 500].map((column) => point(`${rendered}.ppm`, column, 420));
    for (const [index, expected] of [0, 127, 255].entries()) {
        assert.ok(pixels[index].every((actual) => Math.abs(actual - expected) <= 3), JSON.stringify(pixels));
    }
}

test("only known sRGB gray receives the one-channel ICC profile", (context) => {
    const dir = area(context);
    const inputs = [];
    for (const depth of [8, 16]) {
        const maximum = depth === 8 ? 255 : 65535;
        const image = path.join(dir, `gray${depth}.png`);
        const unqualified = path.join(dir, `unknown${depth}.png`);
        const samples = [0, maximum, 0, Math.ceil(maximum / 2), maximum, maximum];
        rasterFixture(image, 2, samples, { width: 3, depth, colorChunks: [chunk("sRGB", Buffer.from([0]))] });
        rasterFixture(unqualified, 2, samples, { width: 3, depth });
        inputs.push(image, unqualified);
    }
    const pdf = path.join(dir, "gray.pdf");
    convert(pdf, inputs, ["--order", "given"]);
    qpdf("--check", pdf);
    const { images } = pdfObjects(pdf);
    checkGrayProfile(pdf);
    for (const [index, id] of images.entries()) {
        const tagged = index % 2 === 0;
        assert.match(qpdf(`--show-object=${id}`, pdf).toString(),
            tagged ? /\/ColorSpace \[ \/ICCBased 4 0 R \]/u : /\/ColorSpace \/DeviceGray/u);
        const bytes = objectStream(pdf, id);
        assert.deepEqual(index < 2 ? [...bytes] : ushortSamples(bytes), index < 2 ? [0, 127, 255] : [0, 32767, 65535]);
    }
    checkGrayRender(dir, pdf, context);
});
