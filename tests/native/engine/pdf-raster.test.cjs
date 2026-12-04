"use strict";

const assert = require("node:assert/strict");
const { Buffer } = require("node:buffer");
const { execFileSync } = require("node:child_process");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const { pngFixtures } = require("../../integration/lib/png-fixtures.cjs");
const { withPdfRaster } = require("../../../src/engine/pdf-raster.js");
const { pdfWriter } = require("../../../src/engine/pdf-writer.js");

const placement = { widthPoints: 48, heightPoints: 48, leftPoints: 12, bottomPoints: 12, widthPixels: 8, heightPixels: 8 };
const geometry = { widthPoints: 72, heightPoints: 72, background: { red: 255, green: 255, blue: 255 } };
const checkpoint = () => undefined;
const { still } = pngFixtures();

async function folder(context) {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), "iftp-prepared-raster-"));
    context.after(() => fs.rm(directory, { recursive: true, force: true }));
    return directory;
}

function edited(source, offset, value) {
    const bytes = Buffer.from(source);
    bytes[offset] = value;
    return bytes;
}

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
    await using sink = await fs.open(path.join(directory, "private.pdf"), "wx");
    const writer = pdfWriter(sink, geometry, 1, checkpoint);
    await writer.start();
    await assert.rejects(writer.finish(), /page count does not match/u);
    await fs.writeFile(file, empty);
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
