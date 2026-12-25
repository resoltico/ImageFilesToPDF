"use strict";

const assert = require("node:assert/strict");
const { execFileSync, spawnSync } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const { Buffer } = require("node:buffer");
const { inflateSync } = require("node:zlib");

const { cli, area, convert, qpdf, pdfObjects, objectStream, chunk, rasterFixture, point, ushortSamples } = require("../../integration/lib/pdf-fixtures.cjs");

test("lossless alpha mattes have exact RGB independently of the page margin",
    { skip: process.platform === "win32" }, (context) => {
        const folder = fs.mkdtempSync(path.join(os.tmpdir(), "iftp-matte-"));
        context.after(() => fs.rmSync(folder, { recursive: true, force: true }));
        for (const channels of [2, 4]) {
            const png = path.join(folder, `${channels}.png`);
            const tiff = path.join(folder, `${channels}.tiff`);
            rasterFixture(png, channels, channels === 2 ? [29, 255, 111, 0] : [29, 29, 29, 255, 111, 222, 42, 0]);
            execFileSync("vips", ["copy", png, tiff]);
            for (const image of [png, tiff]) {
                for (const [options, matte] of [[[], [255, 255, 255]], [["--background", "#8E79E0"], [142, 121, 224]]]) {
                    const pdf = `${image}-${matte[0]}.pdf`;
                    convert(pdf, [image], options);
                    execFileSync("pdfimages", [pdf, pdf]);
                    const embedded = `${pdf}-000.ppm`;
                    assert.deepEqual(point(embedded, 0), [29, 29, 29], image);
                    assert.deepEqual(point(embedded, 1), matte, image);
                    execFileSync("pdftoppm", ["-r", "72", "-singlefile", pdf, `${pdf}-page`]);
                    assert.deepEqual(point(`${pdf}-page.ppm`, 1), matte, "vector margin");
                }
            }
        }
    });

test("lossless normalization preserves gray and RGB ushort samples and scales the alpha matte", (context) => {
    const dir = area(context);
    const matte = [36494, 31097, 57568];
    const cases = [
        [1, [1021, 56535], [1021, 56535]],
        [2, [0, 65535, 123, 0], [0, 0, 0, ...matte]],
        [3, [0, 15907, 31814, 1021, 16928, 32835], [0, 15907, 31814, 1021, 16928, 32835]],
        [4, [123, 456, 789, 65535, 321, 654, 987, 0], [123, 456, 789, ...matte]]
    ];
    for (const [channels, samples, expected] of cases) {
        const png = path.join(dir, `${channels}.png`);
        rasterFixture(png, channels, samples, { depth: 16 });
        const pdf = `${png}.pdf`;
        convert(pdf, [png], ["--background", "#8E79E0"]);
        const [id] = pdfObjects(pdf).images;
        assert.match(qpdf(`--show-object=${id}`, pdf).toString(), /\/BitsPerComponent 16/u);
        assert.deepEqual(ushortSamples(objectStream(pdf, id)), expected);
    }
});

function srgbCodeFromPq(code, maximum) {
    // SMPTE ST 2084 EOTF to absolute luminance, then BT.2408 SDR reference white and IEC 61966-2-1 sRGB.
    const power = (code / maximum) ** (32 / 2523);
    const luminance = 10000 * (Math.max(0, power - 3424 / 4096) / (2413 / 128 - (2392 / 128) * power)) ** (16384 / 2610);
    const linear = Math.min(1, luminance / 203);
    return maximum * (linear <= 0.0031308 ? 12.92 * linear : 1.055 * linear ** (1 / 2.4) - 0.055);
}

function pngChunk(file, type) {
    const png = fs.readFileSync(file);
    for (let offset = 8; offset < png.length;) {
        const length = png.readUInt32BE(offset);
        const end = offset + length + 12;
        if (png.toString("ascii", offset + 4, offset + 8) === type) { return png.subarray(offset, end); }
        offset = end;
    }
    return null;
}

function alternateRgbProfile(dir) {
    const plain = path.join(dir, "plain.png");
    const tagged = path.join(dir, "p3.png");
    const profile = path.join(dir, "p3.icc");
    rasterFixture(plain, 3, [128, 128, 128]);
    execFileSync("vips", ["copy", plain, `${tagged}[profile=p3]`]);
    const icc = pngChunk(tagged, "iCCP");
    const separator = icc.indexOf(0, 8);
    assert.equal(icc[separator + 1], 0);
    fs.writeFileSync(profile, inflateSync(icc.subarray(separator + 2, -4)));
    return profile;
}

function checkMatteRender(dir, pdf) {
    const rendered = `${pdf}-p3`;
    execFileSync("pdftoppm", ["-r", "72", "-singlefile", "-defaultrgbprofile", alternateRgbProfile(dir), pdf, rendered]);
    const raster = point(`${rendered}.ppm`, 372, 420);
    const paper = point(`${rendered}.ppm`, 372, 100);
    assert.ok(raster.every((value, index) => Math.abs(value - paper[index]) <= 2), `${raster} vs ${paper}`);
}

for (const depth of [8, 16]) {
    test(`${depth}-bit tagged gray-alpha RGB agrees with the page matte under alternate device RGB`, (context) => {
        const dir = area(context);
        const max = 2 ** depth - 1;
        const source = path.join(dir, `gray-${depth}.png`);
        const pdf = path.join(dir, `gray-${depth}.pdf`);
        const gray = Math.floor(max / 4);
        const half = Math.floor(max / 2);
        rasterFixture(source, 2, [gray, max, half, half, Math.floor(max / 3), 0, max, max],
            { width: 4, depth, colorChunks: [chunk("sRGB", Buffer.from([0]))] });
        const result = spawnSync(process.execPath, [cli, "machine", "convert", "--request", "-"], {
            input: JSON.stringify({ schemaVersion: 3, contract: "image-files-to-pdf/request/page-layout", inputs: [source],
                destination: { kind: "file", path: pdf }, settings: { background: "#21A5E7" } }),
            encoding: "utf8", timeout: 60000
        });
        assert.equal(result.status, 0, result.stdout + result.stderr);
        const [page] = JSON.parse(result.stdout).documents[0].pageFacts;
        assert.deepEqual([page.colorSpace, page.depth], ["ICCBased-sRGB", depth]);
        const [id] = pdfObjects(pdf).images;
        assert.match(qpdf(`--show-object=${id}`, pdf).toString(), /\/ColorSpace \[ \/ICCBased \d+ 0 R \]/u);
        const bytes = objectStream(pdf, id);
        const observed = depth === 16 ? ushortSamples(bytes) : [...bytes];
        const matte = [33, 165, 231].map((sample) => sample * (max / 255));
        const blended = matte.map((sample) => Math.floor((half * half + sample * (max - half)) / max));
        assert.deepEqual(observed, [gray, gray, gray, ...blended, ...matte, max, max, max]);
        if (process.platform !== "win32") { checkMatteRender(dir, pdf); }
    });
}

function cicpRgbWithIcc(dir, cicp, values) {
    const input = path.join(dir, "plain.png");
    const profile = path.join(dir, "profile.png");
    rasterFixture(input, 3, [0, 0, 0, 0, 0, 0], { depth: 16 });
    execFileSync("vips", ["copy", input, `${profile}[profile=srgb]`]);
    const icc = pngChunk(profile, "iCCP");
    assert.ok(icc, "The fixture must embed the sRGB ICC profile.");
    const hdr = path.join(dir, "hdr.png");
    rasterFixture(hdr, 3, values, { depth: 16, colorChunks: [cicp, icc] });
    return hdr;
}

test("a non-HDR Display P3 profile transforms unchanged RGB16 source samples to sRGB in the PDF", (context) => {
    const dir = area(context);
    const plain = path.join(dir, "plain.png");
    const tagged = path.join(dir, "tagged.png");
    const source = [26214, 39321, 22937, 45875, 29491, 39321];
    // Display P3 decoding, P3-to-XYZ D65, XYZ-to-linear sRGB and sRGB encoding.
    // W3C CSS Color 4 conversion equations, rounded to the closest 16-bit code.
    const expected = [21875, 39756, 20868, 48637, 28529, 39827];
    // Profile and LCMS rounding can differ from the analytical coefficients.
    const tolerance = 48;
    rasterFixture(plain, 3, source, { depth: 16 });
    execFileSync("vips", ["copy", plain, `${tagged}[profile=p3]`]);
    assert.deepEqual([point(tagged, 0), point(tagged, 1)].flat(), source);
    assert.equal(pngChunk(tagged, "cICP"), null);
    const icc = pngChunk(tagged, "iCCP");
    assert.ok(icc, "The fixture must carry the Display P3 ICC profile.");
    const separator = icc.indexOf(0, 8);
    assert.equal(icc[separator + 1], 0);
    const profile = inflateSync(icc.subarray(separator + 2, -4));
    assert.equal(profile.toString("ascii", 16, 20), "RGB ");
    assert.equal(profile.toString("ascii", 36, 40), "acsp");
    const [identity, transformed] = [plain, tagged].map((image) => {
        const pdf = `${image}.pdf`;
        convert(pdf, [image]);
        const [id] = pdfObjects(pdf).images;
        const details = qpdf(`--show-object=${id}`, pdf).toString();
        assert.match(details, /\/BitsPerComponent 16/u);
        assert.match(details, image === tagged ? /\/ColorSpace \[ \/ICCBased \d+ 0 R \]/u : /\/ColorSpace \/DeviceRGB/u);
        return ushortSamples(objectStream(pdf, id));
    });
    const agrees = (samples) => samples.length === expected.length &&
        samples.every((value, index) => Math.abs(value - expected[index]) <= tolerance);
    assert.deepEqual(identity, source);
    assert.equal(agrees(identity), false, "The oracle must reject unconverted samples.");
    assert.ok(agrees(transformed), `${transformed} vs ${expected}`);
});

function assertHdrSamples(png, { channels, depth, expected }) {
    const pdf = `${png}.pdf`;
    convert(pdf, [png], ["--background", "#000000"]);
    const [id] = pdfObjects(pdf).images;
    const details = qpdf(`--show-object=${id}`, pdf).toString();
    assert.match(details, new RegExp(`/BitsPerComponent ${depth}\\b`, "u"));
    assert.match(details, channels === 3 ? /\/ColorSpace \[ \/ICCBased \d+ 0 R \]/u : /\/ColorSpace \/DeviceGray/u);
    const data = objectStream(pdf, id);
    const actual = depth === 16 ? ushortSamples(data) : [...data];
    assert.equal(actual.length, expected.length);
    const tolerance = depth === 16 ? 4 : 1;
    actual.forEach((value, index) => assert.ok(Math.abs(value - expected[index]) <= tolerance, `${png}: ${value} vs ${expected[index]}`));
}

test("HDR PNG conversion honors PQ over ICC and preserves output sample depth and opacity", (context) => {
    const dir = area(context);
    const cicp = chunk("cICP", Buffer.from([9, 16, 0, 1]));
    // The first pixel represents sRGB [70, 130, 200] encoded with BT.2020 primaries and the ST 2084 PQ curve.
    // The second pixel exceeds SDR reference white and clips to white.
    const reference = [25298, 28043, 33877, 52000, 52000, 52000];
    const hdr = cicpRgbWithIcc(dir, cicp, reference);
    const probe = spawnSync("vipsheader", ["-f", "cicp-transfer-characteristics", hdr], { encoding: "utf8" });
    if (probe.status !== 0) {
        assert.match(probe.stderr, /field "cicp-transfer-characteristics" not found/u);
        const pdf = `${hdr}.pdf`;
        const result = spawnSync(process.execPath, [cli, "convert", "--output", pdf, hdr], { encoding: "utf8" });
        assert.equal(result.status, 1);
        assert.match(result.stderr, /Use a libvips build with PNG cICP support/u);
        assert.equal(fs.existsSync(pdf), false);
        return;
    }
    assert.equal(probe.stdout.trim(), "16");

    for (const [file, channels, depth, values, expected] of [
        [hdr, 3, 16, reference, [17990, 33410, 51400, 65535, 65535, 65535]],
        ["gray-alpha16", 2, 16, [32800, 32768, 0, 65535], [srgbCodeFromPq(32800, 65535) * (32768 / 65535), 0]],
        ["grey8", 1, 8, [128, 200], [srgbCodeFromPq(128, 255), 255]]
    ]) {
        const png = file === hdr ? hdr : path.join(dir, `${file}.png`);
        if (file !== hdr) { rasterFixture(png, channels, values, { depth, colorChunks: [cicp] }); }
        assertHdrSamples(png, { channels, depth, expected });
    }
});

test("narrow-range HDR PNG is refused before a PDF target is offered", (context) => {
    const dir = area(context);
    const png = path.join(dir, "narrow-hdr.png");
    const pdf = path.join(dir, "unpublished.pdf");
    const cicp = chunk("cICP", Buffer.from([9, 16, 0, 0]));
    rasterFixture(png, 1, [16384, 32768], { depth: 16, colorChunks: [cicp] });
    const request = { schemaVersion: 3, contract: "image-files-to-pdf/request/page-layout", inputs: [png],
        destination: { kind: "file", path: pdf } };
    for (const action of ["plan", "convert"]) {
        const run = spawnSync(process.execPath, [cli, "machine", action, "--request", "-"],
            { input: JSON.stringify(request), encoding: "utf8" });
        assert.equal(run.status, 1, run.stderr);
        const [issue] = JSON.parse(run.stdout).rejected;
        assert.equal(issue.stage, "inspection");
        assert.equal(issue.code, "unsupported-content");
        assert.match(issue.reason, /Export it as a full-range BT\.2020 HDR PNG or an sRGB PNG/u);
    }
    assert.equal(fs.existsSync(pdf), false);
});

test("exact centered page rectangles honor per-axis sampling bounds", (context) => {
    const dir = area(context);
    const geometry = [["A4", 595.2756, 841.8898], ["Letter", 612, 792]];
    for (const [width, height] of [[1, 16000], [16000, 1]]) {
        const image = path.join(dir, `thin-${width}.png`);
        rasterFixture(image, 3, [], { width, height });
        for (const [paper, short, long] of geometry) {
            for (const orientation of ["Portrait", "Landscape"]) {
                const [pageWidth, pageHeight] = orientation === "Portrait" ? [short, long] : [long, short];
                const pdf = `${image}-${paper}-${orientation}.pdf`;
                convert(pdf, [image], ["--resolution-limit", "72", "--paper-size", paper, "--orientation", orientation]);
                qpdf("--check", pdf);
                const objects = pdfObjects(pdf);
                const expectedScale = Math.min(pageWidth / width, pageHeight / height);
                const rectangle = [expectedScale * width, 0, 0, expectedScale * height,
                    (pageWidth - expectedScale * width) / 2, (pageHeight - expectedScale * height) / 2];
                const matrix = objectStream(pdf, objects.content[0]).toString().match(/^(?<matrix>[-\d. ]+) cm$/mu).groups.matrix.split(" ").map(Number);
                rectangle.forEach((value, index) => assert.ok(Math.abs(value - matrix[index]) < 0.000001, matrix));
                const page = JSON.parse(qpdf("--json", pdf));
                const pageRef = page.pages[0].object;
                assert.deepEqual(page.qpdf[1][`obj:${pageRef}`].value["/MediaBox"], [0, 0, pageWidth, pageHeight]);
                const imageFacts = qpdf(`--show-object=${objects.images[0]}`, pdf).toString();
                for (const [axis, extent] of [["Width", rectangle[0]], ["Height", rectangle[3]]]) {
                    const samples = Number(imageFacts.match(new RegExp(`/${axis} (\\d+)`, "u"))[1]);
                    assert.ok(samples > 0 && samples <= Math.max(1, Math.floor(extent)));
                }
            }
        }
    }
});

test("the margin preserves an eligible JPEG until the inset requires downsampling", (context) => {
    const dir = area(context);
    const jpeg = path.join(dir, "original.jpg");
    execFileSync("vips", ["black", jpeg, "560", "420", "--bands=3"]);
    const pdf = `${jpeg}.pdf`;
    const options = ["--image-metadata", "preserve", "--resolution-limit", "72"];
    convert(pdf, [jpeg], options);
    assert.deepEqual(objectStream(pdf, pdfObjects(pdf).images[0], false), fs.readFileSync(jpeg));

    const inset = path.join(dir, "inset.pdf");
    convert(inset, [jpeg], [...options, "--margin-percent", "5", "--background", "#8E79E0"]);
    const { images, content } = pdfObjects(inset);
    assert.notDeepEqual(objectStream(inset, images[0], false), fs.readFileSync(jpeg));
    assert.match(objectStream(inset, content[0]).toString(), /^535\.74804 0 0 401\.81103 29\.76378 220\.039385 cm$/mu);
    const written = JSON.parse(qpdf("--json", inset));
    const [{ object, images: [{ width, height }] }] = written.pages;
    assert.deepEqual(written.qpdf[1][`obj:${object}`].value["/MediaBox"], [0, 0, 595.2756, 841.8898]);
    assert.ok(width > 0 && width <= 535 && height > 0 && height <= 401, `${width} × ${height} embedded samples`);
    if (process.platform !== "win32") {
        const rendered = path.join(dir, "inset");
        execFileSync("pdftoppm", ["-r", "72", "-singlefile", inset, rendered]);
        assert.deepEqual(point(`${rendered}.ppm`, 15, 421), [142, 121, 224]);
        assert.deepEqual(point(`${rendered}.ppm`, 34, 421), [0, 0, 0]);
    }
});

test("a JPEG exactly at the inset resolution limit is embedded byte for byte", (context) => {
    const dir = area(context);
    const jpeg = path.join(dir, "threshold.jpg");
    const pdf = path.join(dir, "threshold.pdf");
    execFileSync("vips", ["black", jpeg, "918", "400", "--bands=3"]);
    convert(pdf, [jpeg], ["--paper-size", "Letter", "--margin-percent", "5", "--resolution-limit", "120", "--image-metadata", "preserve"]);

    const { images, content } = pdfObjects(pdf);
    assert.match(objectStream(pdf, content[0]).toString(), /^550\.8 0 0 240 30\.6 276 cm$/mu);
    assert.ok(objectStream(pdf, images[0], false).equals(fs.readFileSync(jpeg)), "The PDF should contain the original JPEG bytes.");
});

test("105 distinct input paths keep their independently read image samples in given order", (context) => {
    const dir = area(context);
    const inputs = Array.from({ length: 105 }, (unused, index) => {
        const file = path.join(dir, `${104 - index}.png`);
        rasterFixture(file, 3, [index, 121, 224], { width: 1, height: 1 });
        return file;
    });
    const pdf = path.join(dir, "ordered.pdf");
    convert(pdf, inputs, ["--order", "given"]);
    assert.equal(qpdf("--show-npages", pdf).toString().trim(), "105");
    qpdf("--check", pdf);
    const { pages, qpdf: [, objects] } = JSON.parse(qpdf("--json=2", "--json-key=pages", "--json-key=qpdf",
        "--json-stream-data=inline", "--decode-level=generalized", pdf));
    const samples = pages.map(({ images }) => {
        assert.equal(images.length, 1);
        const { stream: { data } } = objects[`obj:${images[0].object}`];
        return [...Buffer.from(data, "base64")];
    });
    assert.deepEqual(samples, inputs.map((unused, index) => [index, 121, 224]));
});

test("JPEG plan and conversion distinguish the header budget from unsupported content", (context) => {
    const dir = area(context);
    const original = path.join(dir, "source.jpg");
    execFileSync("vips", ["black", original, "12", "8", "--bands=3"]);
    const image = fs.readFileSync(original);
    const comment = Buffer.from("fffe000369", "hex");
    const lower = path.join(dir, "4000-comments.jpg");
    const higher = path.join(dir, "4097-comments.jpg");
    const tagged = (count) => Buffer.concat([image.subarray(0, 2), ...Array(count).fill(comment), image.subarray(2)]);
    fs.writeFileSync(lower, tagged(4000));
    fs.writeFileSync(higher, tagged(4097));
    assert.deepEqual(point(lower, 0), point(higher, 0), "both controls decode as images");
    const pdf = path.join(dir, "preserved.pdf");
    convert(pdf, [lower], ["--image-metadata", "preserve"]);
    assert.deepEqual(objectStream(pdf, pdfObjects(pdf).images[0], false), fs.readFileSync(lower));
    for (const action of ["plan", "convert"]) {
        const request = { schemaVersion: 3, contract: "image-files-to-pdf/request/page-layout", inputs: [higher], destination: { kind: "file", path: path.join(dir, "refused.pdf") } };
        const result = spawnSync(process.execPath, [cli, "machine", action, "--request", "-"], { input: JSON.stringify(request), encoding: "utf8" });
        assert.equal(result.status, 1, result.stderr);
        const [refusal] = JSON.parse(result.stdout).rejected;
        assert.equal(refusal.code, "jpeg-header-budget");
        assert.match(refusal.reason, /header exceeds the 4,096-record inspection limit/u);
    }
    assert.equal(fs.existsSync(path.join(dir, "refused.pdf")), false);
});

function jpegWithComment(input, comment, trailer) {
    execFileSync("vips", ["black", `${input}[keep=none]`, "32", "24", "--bands=3"]);
    const jpeg = fs.readFileSync(input);
    const marker = Buffer.from("fffe0000", "hex");
    marker.writeUInt16BE(comment.length + 2, 2);
    const primary = Buffer.concat([jpeg.subarray(0, 2), marker, comment, jpeg.subarray(2)]);
    fs.writeFileSync(input, Buffer.concat([primary, trailer]));
    return primary;
}

test("confirmed JPEG metadata dispositions agree with the independently extracted primary streams", (context) => {
    const dir = area(context);
    const input = path.join(dir, "tagged.jpg");
    const comment = Buffer.from("synthetic marker text");
    const trailer = Buffer.from("ffe10008457869660000", "hex");
    const primary = jpegWithComment(input, comment, trailer);
    for (const imageMetadata of ["preserve", "strip"]) {
        const pdf = path.join(dir, `${imageMetadata}.pdf`);
        const request = { schemaVersion: 3, contract: "image-files-to-pdf/request/page-layout", inputs: [input],
            destination: { kind: "file", path: pdf }, settings: { imageMetadata } };
        const run = spawnSync(process.execPath, [cli, "machine", "convert", "--request", "-"],
            { input: JSON.stringify(request), encoding: "utf8", timeout: 30000 });
        assert.equal(run.status, 0, run.stdout + run.stderr);
        assert.ok(!run.stdout.includes(comment.toString()));
        qpdf("--check", pdf);
        const bytes = objectStream(pdf, pdfObjects(pdf).images[0], false);
        const preserve = imageMetadata === "preserve";
        assert.equal(bytes.includes(comment), preserve);
        assert.equal(bytes.includes(trailer), false);
        if (preserve) { assert.deepEqual(bytes, primary); }
        const [document] = JSON.parse(run.stdout).documents;
        assert.equal(document.embeddedSourceMetadata, Number(preserve));
        assert.deepEqual(document.pageFacts[0].treatment.metadata, { comment: preserve ? "byte-equal" : "removed",
            exif: "absent", xmp: "absent", iptc: "unknown", gps: "unknown" });
    }
});
