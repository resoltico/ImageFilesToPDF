"use strict";

const { Buffer } = require("node:buffer");
const { withPdfRaster } = require("./pdf-raster.js");
const { HEADER, CATALOG, PAGE_TREE, PROFILE, GRAY_PROFILE, FIRST_PAGE, OBJECTS_PER_PAGE, XREF_ENTRY_BYTES, XREF_GENERATION_OFFSET,
    XREF_FREE_GENERATION, XREF_ENTRIES_PER_BLOCK, SRGB, ICC_DICTIONARY, GRAY_SRGB, GRAY_DICTIONARY,
    ref, paperOf, pageContent, imageDictionary } = require("./pdf-profile.js");

async function writeProfile(id, dictionary, bytes, { object, write }) {
    await object(id, `${dictionary}\nstream\n`, false);
    await write(bytes);
    await write("\nendstream\nendobj\n");
}

// Only the cross-reference offsets grow with page count. Stream bodies are
// copied with one bounded read/write in flight, including on slow disks.
function pdfWriter(sink, geometry, expected, checkpoint) {
    const xref = FIRST_PAGE + expected * OBJECTS_PER_PAGE;
    const offsets = new Float64Array(xref + 1);
    let position = 0;
    let pages = 0;

    async function write(chunk) {
        const bytes = typeof chunk === "string" ? Buffer.from(chunk, "latin1") : chunk;
        let written = 0;
        while (written < bytes.length) {
            checkpoint();
            const { bytesWritten } = await sink.write(bytes, written, bytes.length - written, null);
            if (bytesWritten <= 0) { throw new Error("PDF output stopped accepting bytes."); }
            written += bytesWritten;
            position += bytesWritten;
        }
    }

    async function object(id, value, close = true) {
        offsets[id] = position;
        await write(`${id} 0 obj\n${value}${close ? "\nendobj\n" : ""}`);
    }

    async function start() {
        await write(HEADER);
        await object(CATALOG, `<< /Type /Catalog /Pages ${ref(PAGE_TREE)} >>`);
        await writeProfile(PROFILE, ICC_DICTIONARY, SRGB, { object, write });
        await writeProfile(GRAY_PROFILE, GRAY_DICTIONARY, GRAY_SRGB, { object, write });
    }

    async function image(id, raster, length) {
        await object(id, `${imageDictionary(raster, length)}\nstream\n`, false);
        const payloadStart = position;
        for await (const chunk of raster.chunks) { await write(chunk); }
        const size = position - payloadStart;
        if (size === 0) { throw new Error("Prepared raster stream is empty."); }
        await write("\nendstream\nendobj\n");
        await object(length, String(size));
    }

    async function append(page) {
        if (pages >= expected) { throw new Error("Too many prepared pages."); }
        const pageId = FIRST_PAGE + pages * OBJECTS_PER_PAGE;
        const drawing = pageId + 1;
        const rasterId = drawing + 1;
        const length = rasterId + 1;
        const paper = page.geometry ?? geometry;
        await object(pageId, `<< /Type /Page /Parent ${ref(PAGE_TREE)} /MediaBox [0 0 ${paperOf(paper)}] /Resources << /XObject << /Image ${ref(rasterId)} >> /ColorSpace << /PageRGB [/ICCBased ${ref(PROFILE)}] >> >> /Contents ${ref(drawing)} >>`);
        const operators = pageContent(paper, page.placement);
        await object(drawing, `<< /Length ${operators.length} >>\nstream\n${operators}endstream`);
        await withPdfRaster(page, checkpoint, (raster) => image(rasterId,
            { ...raster, srgb: page.colorSpace === "srgb", graySrgb: page.colorSpace === "gray-srgb" }, length));
        pages += 1;
    }

    async function finish() {
        if (pages !== expected) { throw new Error("Prepared page count does not match the document plan."); }
        await object(PAGE_TREE, `<< /Type /Pages /Count ${pages} /Kids [\n`, false);
        for (let id = FIRST_PAGE; id < xref; id += OBJECTS_PER_PAGE) { await write(`${ref(id)}\n`); }
        await write("] >>\nendobj\n");
        const entries = offsets.length;
        await object(xref, `<< /Type /XRef /Size ${entries} /Root ${ref(CATALOG)} /W [1 8 2] /Length ${entries * XREF_ENTRY_BYTES} >>\nstream\n`, false);
        for (let base = 0; base < entries; base += XREF_ENTRIES_PER_BLOCK) {
            const count = Math.min(XREF_ENTRIES_PER_BLOCK, entries - base);
            const block = Buffer.alloc(count * XREF_ENTRY_BYTES);
            for (let index = 0; index < count; index += 1) {
                const entry = index * XREF_ENTRY_BYTES;
                if (base + index === 0) { block.writeUInt16BE(XREF_FREE_GENERATION, entry + XREF_GENERATION_OFFSET); }
                else {
                    block[entry] = 1;
                    block.writeBigUInt64BE(BigInt(offsets[base + index]), entry + 1);
                }
            }
            await write(block);
        }
        await write(`\nendstream\nendobj\nstartxref\n${offsets[xref]}\n%%EOF\n`);
    }

    return { start, append, finish };
}

module.exports = { pdfWriter };
