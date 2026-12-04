"use strict";

const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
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

function rasterFixture(file, channels, values, { depth = 8, width = 2, height = 1 } = {}) {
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
        chunk("IHDR", header), chunk("IDAT", deflateSync(pixels)), chunk("IEND", Buffer.alloc(0))]));
}

function point(file, horizontal) {
    return execFileSync("vips", ["getpoint", file, String(horizontal), "0"], { encoding: "utf8" }).trim().split(/\s+/u).map(Number);
}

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

function area(context) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "iftp-writer-"));
    context.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    return dir;
}

function ushortSamples(bytes) {
    assert.equal(bytes.length % 2, 0);
    return Array.from({ length: bytes.length / 2 }, (unused, index) => bytes.readUInt16BE(index * 2));
}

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
                const matrix = objectStream(pdf, objects.content[0]).toString().match(/^(?<matrix>[\d. ]+) cm$/mu).groups.matrix.split(" ").map(Number);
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

test("eligible JPEG streams preserve source bytes", (context) => {
    const dir = area(context);
    const jpeg = path.join(dir, "original.jpg");
    execFileSync("vips", ["black", jpeg, "64", "48", "--bands=3"]);
    const pdf = `${jpeg}.pdf`;
    convert(pdf, [jpeg], ["--image-metadata", "preserve"]);
    assert.deepEqual(objectStream(pdf, pdfObjects(pdf).images[0], false), fs.readFileSync(jpeg));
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
    assert.deepEqual(pdfObjects(pdf).images.map((id) => [...objectStream(pdf, id)]),
        inputs.map((unused, index) => [index, 121, 224]));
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
        const request = { schemaVersion: 2, contract: "image-files-to-pdf/request/destination", inputs: [higher], destination: { kind: "file", path: path.join(dir, "refused.pdf") } };
        const { spawnSync } = require("node:child_process");
        const result = spawnSync(process.execPath, [cli, "machine", action, "--request", "-"], { input: JSON.stringify(request), encoding: "utf8" });
        assert.equal(result.status, 1, result.stderr);
        const [refusal] = JSON.parse(result.stdout).rejected;
        assert.equal(refusal.code, "jpeg-header-budget");
        assert.match(refusal.reason, /header exceeds the 4,096-record inspection limit/u);
    }
    assert.equal(fs.existsSync(path.join(dir, "refused.pdf")), false);
});
