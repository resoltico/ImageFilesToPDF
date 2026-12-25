"use strict";

const assert = require("node:assert/strict");
const { Buffer } = require("node:buffer");
const { execFileSync } = require("node:child_process");
const { randomBytes } = require("node:crypto");
const fs = require("node:fs/promises");
const path = require("node:path");
const test = require("node:test");
const { crc32, deflateSync } = require("node:zlib");
const { pngFixtures, rgb16Png } = require("../../integration/lib/png-fixtures.cjs");
const { withPdfRaster, rasterEvidence, jpegStreamFacts } = require("../../../src/engine/pdf-raster.js");
const { pdfWriter } = require("../../../src/engine/pdf-writer.js");
const { readStagedPdf } = require("../../../src/engine/pdf-reader.js");
const { pdfFacts } = require("../../../src/engine/filesystem.js");
const { placement, geometry, checkpoint, folder, writePages, edited, insertAt, jpegSegment } = require("../../integration/lib/pdf-reader-fixture.cjs");

const { still } = pngFixtures();

test("closed PDF read-back checks ordered page evidence and the xref block boundary", async (context) => {
    const directory = await folder(context);
    const imagePath = path.join(directory, "prepared.png");
    await fs.writeFile(imagePath, still);
    const page = { path: imagePath, encoding: "png", placement, colorSpace: "srgb" };
    const evidence = await rasterEvidence(page, checkpoint);
    const document = path.join(directory, "document.pdf");
    // With both ICC profiles, 126 pages fit in one xref block; 127 cross it.
    for (const pages of [126, 127, 128]) {
        const file = path.join(directory, `${pages}.pdf`);
        await writePages(file, page, pages);
        assert.equal(await readStagedPdf(file, pdfFacts(file), null, { checkpoint }), pages);
    }
    await writePages(document, page, 1);
    const expectation = { geometry, pages: [evidence] };
    assert.equal(await readStagedPdf(document, pdfFacts(document), expectation, { checkpoint }), 1);
    const bytes = await fs.readFile(document, "latin1");
    assert.match(bytes, /\/PageRGB \[\/ICCBased 3 0 R\]/u);
    assert.match(bytes, /\/ColorSpace \[\/ICCBased 3 0 R\]/u);
    await fs.writeFile(document, bytes.replace("48 0 0 48 12 12 cm", "48 0 0 48 11 12 cm"), "latin1");
    assert.equal(await readStagedPdf(document, pdfFacts(document), null, { checkpoint }), 1);
    await assert.rejects(readStagedPdf(document, pdfFacts(document), expectation, { checkpoint }), { evidence: "invalid-pdf" });
    const badXref = bytes.replace(/(?<label>\nstartxref\n)(?<value>\d+)/u, (unused, label, value) => label + (Number(value) + 1));
    await fs.writeFile(document, badXref, "latin1");
    await assert.rejects(readStagedPdf(document, pdfFacts(document), null, { checkpoint }), { evidence: "invalid-pdf" });
    await fs.writeFile(document, bytes.replace("%ImageFilesToPDF:2", "%ImageFilesToPDF:1"), "latin1");
    for (const intended of [null, expectation]) {
        await assert.rejects(readStagedPdf(document, pdfFacts(document), intended, { checkpoint }), (error) =>
            error.evidence === undefined && /could not be verified/u.test(error.message));
    }
});

test("fresh read-back rejects swapped same-size rasters in an otherwise valid PDF", async (context) => {
    const directory = await folder(context);
    const document = path.join(directory, "document.pdf");
    const pages = [];
    for (const [name, sample] of [["red", [65535, 0, 0]], ["green", [0, 65535, 0]]]) {
        const imagePath = path.join(directory, `${name}.png`);
        await fs.writeFile(imagePath, rgb16Png([sample]));
        pages.push({ path: imagePath, encoding: "png", placement, colorSpace: "srgb" });
    }
    const evidence = await Promise.all(pages.map((page) => rasterEvidence(page, checkpoint)));
    {
        await using sink = await fs.open(document, "wx");
        const writer = pdfWriter(sink, geometry, 2, checkpoint);
        await writer.start();
        for (const page of pages.toReversed()) { await writer.append(page); }
        await writer.finish();
    }
    execFileSync("qpdf", ["--check", document]);
    execFileSync("pdfcpu", ["validate", "--conf", "disable", "--mode=strict", document]);
    const facts = pdfFacts(document);
    assert.equal(await readStagedPdf(document, facts, null, { checkpoint }), 2);
    assert.equal(await readStagedPdf(document, facts, { geometry, pages: evidence.toReversed() }, { checkpoint }), 2);
    await assert.rejects(readStagedPdf(document, facts, { geometry, pages: evidence }, { checkpoint }), { evidence: "invalid-pdf" });
});

test("read-back streams a large Flate image in bounded reads", async (context) => {
    const directory = await folder(context);
    const document = path.join(directory, "document.pdf");
    const imagePath = path.join(directory, "prepared.png");
    const height = 128, width = 256;
    const rows = Array.from({ length: height }, () => {
        const bytes = randomBytes(width * 3 * 2);
        return Array.from({ length: width * 3 }, (unused, column) => bytes.readUInt16BE(column * 2));
    });
    await fs.writeFile(imagePath, rgb16Png(rows));
    await writePages(document, { path: imagePath, encoding: "png", placement: { ...placement, widthPixels: width, heightPixels: height } }, 1);
    await using probe = await fs.open(document, "r");
    const prototype = Object.getPrototypeOf(probe);
    const { read } = prototype;
    let total = 0;
    const blockLimit = 64 * 1024;
    const measurement = {
        read(buffer, offset, length, position) {
            assert.ok(length <= blockLimit, `Read requested ${length} bytes.`);
            total += length;
            return read.call(this, buffer, offset, length, position);
        }
    };
    context.mock.method(prototype, "read", measurement.read);
    const facts = pdfFacts(document);
    assert.ok(facts.size > 2 * blockLimit, "The fixture must require multiple reads.");
    assert.equal(await readStagedPdf(document, facts, null, { checkpoint }), 1);
    assert.ok(total <= facts.size + 4096, `Read ${total} bytes for a ${facts.size}-byte PDF.`);
});

test("read-back checks the exact Flate input and every PNG row selector", async (context) => {
    const directory = await folder(context);
    const image = path.join(directory, "prepared.png");
    const idat = still.indexOf("IDAT");
    const page = { path: image, encoding: "png", placement };
    // Keep PDF objects and length fields valid by letting the writer wrap each
    // candidate. Only the payload framing or expanded samples are different.
    const valid = deflateSync(Buffer.from([0, 35, 89, 222]));
    const payloads = {
        valid,
        "row selector": deflateSync(Buffer.from([5, 35, 89, 222])),
        "short row": deflateSync(Buffer.from([0, 35, 89])),
        "empty decoded image": deflateSync(Buffer.alloc(0)),
        "corrupt zlib stream": Buffer.from("not zlib"),
        "extra sample": deflateSync(Buffer.from([0, 35, 89, 222, 0])),
        "unused compressed bytes": Buffer.concat([valid, Buffer.from("\nendstream\nendobj\n")])
    };
    for (const [name, data] of Object.entries(payloads)) {
        const chunk = Buffer.alloc(data.length + 12);
        chunk.writeUInt32BE(data.length);
        chunk.write("IDAT", 4);
        data.copy(chunk, 8);
        chunk.writeUInt32BE(crc32(chunk.subarray(4, -4)), chunk.length - 4);
        await fs.writeFile(image, Buffer.concat([still.subarray(0, idat - 4), chunk, still.subarray(-12)]));
        const pdf = path.join(directory, `${name}.pdf`);
        await writePages(pdf, page, 1);
        const inspect = readStagedPdf(pdf, pdfFacts(pdf), null, { checkpoint });
        if (name === "valid") { assert.equal(await inspect, 1); }
        else { await assert.rejects(inspect, { evidence: "invalid-pdf" }, name); }
    }
});

test("read-back keeps a JPEG short read operational and unverified", async (context) => {
    const file = path.join(await folder(context), "short.jpg");
    await fs.writeFile(file, Buffer.from([255]));
    await using handle = await fs.open(file, "r");
    const read = () => assert.fail("An incomplete signature must stop before scanning.");
    await assert.rejects(jpegStreamFacts({ handle, read, path: file, checkpoint }, 0, 20), (error) =>
        error.evidence === undefined && /could not be verified/u.test(error.message));
});

test("JPEG read-back requires complete frame and scan component lists", async (context) => {
    const file = path.join(await folder(context), "prepared.jpg");
    execFileSync("vips", ["black", `${file}[keep=none]`, "8", "8", "--bands=3"]);
    const original = await fs.readFile(file);
    const frame = original.indexOf(Buffer.from([255, 192]));
    const scan = original.indexOf(Buffer.from([255, 218]));
    assert.ok(frame > 0 && scan > frame);
    const read = async (candidate) => {
        await fs.writeFile(file, candidate);
        await using handle = await fs.open(file, "r");
        const io = { handle, read: async (offset, length) => {
            const data = Buffer.alloc(length);
            const { bytesRead } = await handle.read(data, 0, length, offset);
            return data.subarray(0, bytesRead);
        }, path: file, checkpoint };
        return await jpegStreamFacts(io, 0, candidate.length);
    };
    assert.deepEqual(await read(original), { width: 8, height: 8, depth: 8, channels: 3, metadata: new Set() });
    const end = original.length - 2;
    assert.deepEqual(original.subarray(end), Buffer.from("ffd9", "hex"));
    const comment = jpegSegment(254, Buffer.from("between JPEG scans"));
    const withComment = insertAt(original, end, comment);
    assert.deepEqual((await read(insertAt(withComment, 2, Buffer.from([255])))).metadata, new Set(["comment"]));
    assert.equal((await read(insertAt(original, 2, Buffer.alloc(8192, 255)))).kind, "budget");
    assert.equal((await read(insertAt(withComment, end + comment.length, Buffer.alloc(8192, 255)))).kind, "budget");
    const frameLength = original.readUInt16BE(frame + 2);
    for (const [name, candidate] of [
        ["short signature", original.subarray(0, 3)],
        ["wrong signature", edited(original, 0, 0)],
        ["truncated marker", original.subarray(0, 4)],
        ["invalid prefix", edited(original, 2, 0)],
        ["nested start marker", edited(original, 3, 216)],
        ["short segment length", edited(original, 5, 1)],
        ["segment longer than the JPEG", edited(original, 4, 255)],
        ["unsupported frame", edited(original, frame + 1, 195)],
        ["unsupported sample precision", edited(original, frame + 4, 12)],
        ["scan before frame", Buffer.concat([original.subarray(0, frame), original.subarray(scan)])],
        ["second frame before first scan", insertAt(original, scan, original.subarray(frame, frame + 2 + frameLength))],
        ["second frame after first scan", insertAt(original, end, original.subarray(frame, frame + 2 + frameLength))],
        ["marker defining new height after scan", insertAt(original, end, jpegSegment(220, Buffer.alloc(2)))],
        ["extra scan after entropy with too few components", insertAt(original, end, jpegSegment(218, Buffer.alloc(5)))],
        ["extra scan after entropy with too many components", insertAt(original, end, jpegSegment(218, Buffer.alloc(12)))],
        ["duplicate scan selector", edited(original, scan + 7, original[scan + 5])]
    ]) {
        assert.equal(await read(candidate), null, name);
    }
    for (const [name, offset, value] of [
        ["frame missing component declarations", frame + 3, 8],
        ["duplicate frame component", frame + 13, original[frame + 10]],
        ["scan count inconsistent with segment size", scan + 4, 1],
        ["scan selector absent from frame", scan + 5, 255]
    ]) {
        assert.equal(await read(edited(original, offset, value)), null, name);
    }
});

async function readPrepared(file, encoding, bytes) {
    await fs.writeFile(file, bytes);
    const page = { path: file, encoding, placement };
    return withPdfRaster(page, checkpoint, async (raster) => {
        const chunks = [];
        for await (const chunk of raster.chunks) { chunks.push(chunk); }
        return { width: raster.width, height: raster.height, bytes: Buffer.concat(chunks) };
    });
}

test("the PDF reader refuses malformed prepared PNGs and dimensions outside their placement", async (context) => {
    const file = path.join(await folder(context), "prepared.png");
    const headerError = /must be non-interlaced, opaque gray or RGB at 8 or 16 bits/u;
    for (const [offset, value] of [[0, 0], [11, 12], [12, 0], [24, 4], [25, 6], [28, 1]]) {
        await assert.rejects(readPrepared(file, "png", edited(still, offset, value)), headerError);
    }
    for (const [offset, value] of [[19, 0], [23, 0], [19, 9], [23, 9]]) {
        await assert.rejects(readPrepared(file, "png", edited(still, offset, value)), /outside the sampling bounds/u);
    }
    await assert.rejects(readPrepared(file, "png", still.subarray(0, 20)), /Unexpected end of prepared raster/u);
    const idat = still.indexOf("IDAT");
    for (const chunks of [still.subarray(0, 33), edited(still, idat - 1, 255), edited(still, idat, 65),
        Buffer.concat([still.subarray(0, idat), Buffer.from("tRNS"), still.subarray(idat + 4)])]) {
        await assert.rejects(readPrepared(file, "png", chunks), /Unexpected chunks in prepared PNG/u);
    }
    const text = Buffer.from("0000000374455874410042df6ac413", "hex");
    const withText = Buffer.concat([still.subarray(0, idat - 4), text, still.subarray(idat - 4)]);
    assert.deepEqual(await readPrepared(file, "png", withText), { width: 1, height: 1, bytes: still.subarray(idat + 4, idat + 16) });
});

test("the PDF reader refuses invalid JPEG framing and preserves a real JPEG with a fill byte", async (context) => {
    const file = path.join(await folder(context), "prepared.jpg");
    execFileSync("vips", ["black", file, "8", "8", "--bands=3"]);
    const ordinary = await fs.readFile(file);
    const withFill = Buffer.concat([ordinary.subarray(0, 2), Buffer.from([255]), ordinary.subarray(2)]);
    assert.deepEqual(await readPrepared(file, "jpeg", withFill), { width: 8, height: 8, bytes: withFill });
    const overBudget = Buffer.concat([ordinary.subarray(0, 2), Buffer.alloc(4097, 255), ordinary.subarray(2)]);
    await assert.rejects(readPrepared(file, "jpeg", overBudget), /must be 8-bit gray or RGB/u);
    await assert.rejects(readPrepared(file, "jpeg", Buffer.from("0000", "hex")), /Invalid prepared JPEG/u);
    for (const hex of ["ffd8", "ffd800e00002", "ffd8ffda0002", "ffd8ffd90002", "ffd8ffe00001", "ffd8ffe00010"]) {
        await assert.rejects(readPrepared(file, "jpeg", Buffer.from(hex, "hex")), /must be 8-bit gray or RGB/u);
    }
});

test("the PDF writer refuses empty raster streams and incorrect page counts", async (context) => {
    const directory = await folder(context);
    const file = path.join(directory, "prepared.png");
    const idat = still.indexOf("IDAT");
    const empty = Buffer.concat([still.subarray(0, idat - 4), Buffer.from("000000004944415435af061e", "hex"), still.subarray(-12)]);
    const page = { path: file, encoding: "png", placement };
    await fs.writeFile(file, empty);
    assert.equal((await rasterEvidence(page, checkpoint)).digest,
        "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855");
    await using sink = await fs.open(path.join(directory, "private.pdf"), "wx");
    const writer = pdfWriter(sink, geometry, 1, checkpoint);
    await writer.start();
    await assert.rejects(writer.finish(), /page count does not match/u);
    await assert.rejects(writer.append(page), /Prepared raster stream is empty/u);
    await fs.writeFile(file, still);
    await using cleanSink = await fs.open(path.join(directory, "complete.pdf"), "wx");
    const completed = pdfWriter(cleanSink, geometry, 1, checkpoint);
    await completed.start();
    await completed.append(page);
    await assert.rejects(completed.append(page), /Too many prepared pages/u);
    await completed.finish();
});

test("a zero-byte sink acknowledgement ends the write", async (context) => {
    const directory = await folder(context);
    await using sink = await fs.open(path.join(directory, "private.pdf"), "wx");
    sink.write = () => Promise.resolve({ bytesWritten: 0 });
    const writer = pdfWriter(sink, geometry, 1, checkpoint);
    await assert.rejects(writer.start(), /stopped accepting bytes/u);
    assert.equal((await sink.stat()).size, 0);
});
