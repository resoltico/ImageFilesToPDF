"use strict";

const assert = require("node:assert/strict");
const { Buffer } = require("node:buffer");
const { execFileSync } = require("node:child_process");
const fs = require("node:fs/promises");
const path = require("node:path");
const streamPromises = require("node:stream/promises");
const test = require("node:test");
const { pngFixtures } = require("../../integration/lib/png-fixtures.cjs");
const { rasterEvidence } = require("../../../src/engine/pdf-raster.js");
const { readStagedPdf } = require("../../../src/engine/pdf-reader.js");
const { pdfFacts } = require("../../../src/engine/filesystem.js");
const { placement, geometry, checkpoint, folder, writePages, edited, insertAt, jpegSegment } = require("../../integration/lib/pdf-reader-fixture.cjs");

const { still } = pngFixtures();
const invalid = { evidence: "invalid-pdf" };
const unverified = (error) => error.evidence === undefined && /could not be verified/u.test(error.message);

function xrefTable(bytes) {
    const { groups: { offset } } = /\nstartxref\n(?<offset>\d+)\n%%EOF\n$/u.exec(bytes.toString("latin1"));
    const start = Number(offset);
    return { start, table: bytes.indexOf("\nstream\n", start) + "\nstream\n".length };
}

// Repair the offsets so malformed object contents reach their own validation.
function replaceText(bytes, from, to) {
    const offset = bytes.indexOf(from);
    assert.ok(offset >= 0, `Fixture must contain ${from}`);
    const result = Buffer.concat([bytes.subarray(0, offset), Buffer.from(to, "latin1"), bytes.subarray(offset + from.length)]);
    const delta = to.length - from.length;
    if (delta === 0) { return result; }
    const { start, table } = xrefTable(bytes);
    assert.ok(offset + from.length <= start);
    const streamEnd = bytes.indexOf("\nendstream\n", table);
    for (let entry = table + 11; entry < streamEnd; entry += 11) {
        const previous = Number(bytes.readBigUInt64BE(entry + 1));
        const position = previous > offset ? previous + delta : previous;
        result.writeBigUInt64BE(BigInt(position), entry + delta + 1);
    }
    const trailer = result.lastIndexOf("\nstartxref\n");
    return Buffer.concat([result.subarray(0, trailer), Buffer.from(`\nstartxref\n${start + delta}\n%%EOF\n`)]);
}

async function pngPdf(context) {
    const directory = await folder(context);
    const image = path.join(directory, "prepared.png");
    const file = path.join(directory, "document.pdf");
    await fs.writeFile(image, still);
    const page = { path: image, encoding: "png", placement, colorSpace: "srgb" };
    await writePages(file, page);
    return { file, page, original: await fs.readFile(file) };
}

async function refuse(file, bytes, label, expectation = null) {
    await fs.writeFile(file, bytes);
    await assert.rejects(readStagedPdf(file, pdfFacts(file), expectation, { checkpoint }), invalid, label);
}

test("read-back refuses damaged xref framing and entries", async (context) => {
    const { file, original } = await pngPdf(context);
    const { start, table } = xrefTable(original);
    const catalogEntry = table + 11;
    const catalogPosition = Number(original.readBigUInt64BE(catalogEntry + 1));
    const pastXref = Buffer.from(original);
    pastXref.writeBigUInt64BE(BigInt(start + 1), catalogEntry + 1);
    const withOffset = (offset) => Buffer.from(original.toString("latin1").replace(`startxref\n${start}`, `startxref\n${offset}`), "latin1");
    const withXrefId = (id) => Buffer.from(original.toString("latin1")
        .replace("9 0 obj\n<< /Type /XRef", `${id} 0 obj\n<< /Type /XRef`), "latin1");
    for (const [label, bytes] of [
        ["trailer offset past EOF", withOffset(original.length + 1)],
        ["trailer offset not representable", withOffset("9".repeat(320))],
        ["unaligned xref object ID", withXrefId(8)],
        ["zero pages", withXrefId(5)],
        ["more xref entries than the file can contain", withXrefId(997)],
        ["free entry kind", edited(original, table, 1)],
        ["nonzero free entry position", edited(original, table + 8, 1)],
        ["free entry generation", edited(original, table + 10, 0)],
        ["live entry kind", edited(original, catalogEntry, 0)],
        ["nonzero live generation", edited(original, catalogEntry + 10, 1)],
        ["live entry past xref", pastXref],
        ["misplaced catalog", edited(original, catalogEntry + 8, (catalogPosition + 1) % 256)]
    ]) {
        await refuse(file, bytes, label);
    }
});

test("read-back refuses malformed page references, drawing fields and raster dictionaries", async (context) => {
    const { file, original } = await pngPdf(context);
    const operators = /6 0 obj\n<< \/Length (?<length>\d+) >>\nstream\n(?<drawing>[\s\S]+?)endstream/u.exec(original.toString("latin1"));
    const { length, drawing } = operators.groups;
    const oversizedCoordinate = drawing.replace("48 0 0 48", `${"9".repeat(309)} 0 0 48`);
    assert.ok(oversizedCoordinate.length < 512);
    for (const [label, from, to] of [
        ["malformed page dictionary", "/Type /Page /Parent", "/Type /Page /parent"],
        ["wrong image ID", "/Image 7 0 R", "/Image 8 0 R"],
        ["wrong drawing ID", "/Contents 6 0 R", "/Contents 7 0 R"],
        ["invalid drawing length syntax", "6 0 obj\n<< /Length", "6 0 obj\n<< /length"],
        ["zero drawing length", `6 0 obj\n<< /Length ${length}`, "6 0 obj\n<< /Length 0"],
        ["out-of-bounds drawing length", `6 0 obj\n<< /Length ${length}`, "6 0 obj\n<< /Length 999"],
        ["malformed drawing", "/Image Do", "/Image do"],
        ["drawing and page width differ", "0 0 72 72 re", "0 0 71 72 re"],
        ["drawing and page height differ", "0 0 72 72 re", "0 0 72 71 re"],
        ["background out of range", "1 1 1 scn", "2 1 1 scn"],
        ["nonfinite image width", operators[0], operators[0].replace(`Length ${length}`, `Length ${oversizedCoordinate.length}`)
            .replace(drawing, oversizedCoordinate)],
        ["zero page width", "72 72", "00 72"],
        ["zero page height", "72 72", "72 00"],
        ["image has zero width", "48 0 0 48", "00 0 0 48"],
        ["image has zero height", "48 0 0 48", "48 0 0 00"],
        ["image overflows horizontally", "12 12 cm", "99 12 cm"],
        ["image overflows vertically", "12 12 cm", "12 99 cm"],
        ["malformed raster dictionary", "/Subtype /Image", "/Subtype /image"],
        ["zero raster width", "/Width 1", "/Width 0"],
        ["zero raster height", "/Height 1", "/Height 0"],
        ["raster exceeds pixel budget", "/Width 1", "/Width 100000001"],
        ["wrong predictor", "/Predictor 15", "/Predictor 14"]
    ]) {
        const changed = replaceText(original, from, to);
        const matchingDrawing = label.startsWith("zero page") ? replaceText(changed, "0 0 72 72 re", `0 0 ${to} re`) : changed;
        await refuse(file, matchingDrawing, label);
    }
});

test("read-back checks expected page geometry and raster descriptors", async (context) => {
    const { file, page, original } = await pngPdf(context);
    const evidence = await rasterEvidence(page, checkpoint);
    await refuse(file, original, "expected page geometry differs", { geometry: { ...geometry, widthPoints: 73 }, pages: [evidence] });
    for (const fields of [{ width: 2 }, { srgb: false }, { graySrgb: true }]) {
        await refuse(file, original, "expected raster descriptor differs", { geometry, pages: [{ ...evidence, ...fields }] });
    }
});

function readerWithMaskedPipelineError(context, sourceFailure) {
    const { pipeline } = streamPromises;
    const mock = context.mock.method(streamPromises, "pipeline", async (...streams) => {
        try { return await pipeline(...streams); }
        catch (error) {
            assert.equal(error, sourceFailure);
            throw Object.assign(new Error("Pipeline reported cancellation."), { code: "ABORT_ERR" });
        }
    });
    const modulePath = require.resolve("../../../src/engine/pdf-reader.js");
    const loaded = require.cache[modulePath];
    delete require.cache[modulePath];
    try { return require("../../../src/engine/pdf-reader.js").readStagedPdf; }
    finally {
        require.cache[modulePath] = loaded;
        mock.mock.restore();
    }
}

test("read-back preserves read failures and refuses a stale PDF observation", async (context) => {
    const { file, original } = await pngPdf(context);
    const facts = pdfFacts(file);
    await assert.rejects(readStagedPdf(file, { ...facts, size: facts.size + 1 }, null, { checkpoint }), unverified);
    const idat = still.indexOf("IDAT");
    const body = original.indexOf(still.subarray(idat + 4, idat + 4 + still.readUInt32BE(idat - 4)));
    assert.ok(body > 0);
    await using probe = await fs.open(file, "r");
    const prototype = Object.getPrototypeOf(probe);
    const { read } = prototype;
    let fault = () => ({ bytesRead: 0 });
    const operations = {
        async read(buffer, offset, length, position) {
            if (position !== body) { return await read.call(this, buffer, offset, length, position); }
            return await fault();
        }
    };
    context.mock.method(prototype, "read", operations.read);
    await assert.rejects(readStagedPdf(file, facts, null, { checkpoint }), unverified);
    for (const code of ["EIO", "ABORT_ERR"]) {
        const failure = Object.assign(new Error(`Injected PDF stream read failure: ${code}`), { code });
        fault = () => { throw failure; };
        await assert.rejects(readStagedPdf(file, facts, null, { checkpoint }), (error) =>
            code === "EIO" ? unverified(error) && error.cause === failure : error === failure);
    }

    // Model a pipeline that reports cancellation after the source emitted its I/O error.
    const originalFailure = Object.assign(new Error("Source read failed before cancellation."), { code: "EIO" });
    fault = () => { throw originalFailure; };
    const reading = readerWithMaskedPipelineError(context, originalFailure);
    await assert.rejects(reading(file, facts, null, { checkpoint }), (error) => unverified(error) && error.cause === originalFailure);
});

test("native read-back reports the grayscale ICC profile from a verified page", async (context) => {
    const directory = await folder(context);
    const image = path.join(directory, "gray.png");
    const file = path.join(directory, "gray.pdf");
    execFileSync("vips", ["black", `${image}[keep=none]`, "8", "8"]);
    const page = { path: image, encoding: "png", placement, colorSpace: "gray-srgb" };
    await writePages(file, page);
    const evidence = await rasterEvidence(page, checkpoint);
    let measured = [];
    const expected = { geometry: { ...geometry, resolutionLimit: 300 }, pages: [evidence] };
    assert.equal(await readStagedPdf(file, pdfFacts(file), expected, { checkpoint, verifiedPages: (pages) => { measured = pages; } }), 1);
    assert.equal(measured[0].colorSpace, "ICCBased-gray-sRGB");
});

async function jpegPdf(context) {
    const directory = await folder(context);
    const image = path.join(directory, "prepared.jpg");
    const file = path.join(directory, "document.pdf");
    execFileSync("vips", ["black", `${image}[keep=none]`, "8", "8", "--bands=3"]);
    const original = await fs.readFile(image);
    const jpeg = insertAt(original, 2, jpegSegment(254, Buffer.from("synthetic comment")));
    await fs.writeFile(image, jpeg);
    const page = { path: image, encoding: "jpeg", placement, colorSpace: "srgb" };
    await writePages(file, page);
    return { file, page, jpeg };
}

test("PDF read-back reports the verified JPEG metadata dispositions", async (context) => {
    const { file, page } = await jpegPdf(context);
    const evidence = await rasterEvidence(page, checkpoint);
    const facts = pdfFacts(file);
    assert.equal(await readStagedPdf(file, facts, null, { checkpoint }), 1);
    for (const [treatment, metadata] of [
        [null, undefined],
        [{ format: "JPEG", embedding: "unchanged-primary-jpeg", jpegMetadata: ["comment", "exif"] },
            { comment: "byte-equal", exif: "removed", xmp: "absent" }],
        [{ format: "JPEG", embedding: "reencoded", jpegMetadata: ["comment"] },
            { comment: "unknown", exif: "absent", xmp: "absent" }],
        [{ format: "JPEG", embedding: "reencoded" },
            { comment: "unknown", exif: "absent", xmp: "absent" }]
    ]) {
        let pages = [];
        const expectation = { geometry: { ...geometry, resolutionLimit: 300 }, pages: [{ ...evidence, treatment }] };
        assert.equal(await readStagedPdf(file, facts, expectation, { checkpoint, verifiedPages: (result) => { pages = result; } }), 1);
        assert.equal(pages[0].colorSpace, "ICCBased-sRGB");
        assert.deepEqual(pages[0].treatment?.metadata, metadata && { ...metadata, iptc: "unknown", gps: "unknown" });
    }
});

test("PDF read-back rejects mismatched JPEG facts and defers an exhausted scan budget", async (context) => {
    const { file, page, jpeg } = await jpegPdf(context);
    const pdf = await fs.readFile(file);
    const jpegOffset = pdf.indexOf(jpeg);
    assert.ok(jpegOffset > 0);
    for (const [name, changed] of [
        ["JPEG signature", edited(pdf, jpegOffset, 0)],
        ["JPEG width", replaceText(pdf, "/Width 8", "/Width 7")],
        ["JPEG height", replaceText(pdf, "/Height 8", "/Height 7")],
        ["JPEG channels", replaceText(pdf, "/ColorSpace [/ICCBased 3 0 R]", "/ColorSpace [/ICCBased 4 0 R]")],
        ["JPEG depth", replaceText(pdf, "/BitsPerComponent 8 /Filter /DCTDecode", "/BitsPerComponent 16 /Filter /DCTDecode")]
    ]) {
        await refuse(file, changed, name);
    }
    const budgetPdf = path.join(path.dirname(file), "over-budget.pdf");
    const metadataThenFill = Buffer.concat([jpegSegment(254, Buffer.from("after entropy")), Buffer.alloc(8192, 255)]);
    await fs.writeFile(page.path, insertAt(jpeg, jpeg.length - 2, metadataThenFill));
    await writePages(budgetPdf, page);
    await assert.rejects(readStagedPdf(budgetPdf, pdfFacts(budgetPdf), null, { checkpoint }), unverified);
});
