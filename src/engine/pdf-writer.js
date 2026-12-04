"use strict";

const { Buffer } = require("node:buffer");
const { withPdfRaster } = require("./pdf-raster.js");

const CATALOG = 1;
const PAGE_TREE = 2;
const FIRST_PAGE = 3;
const OBJECTS_PER_PAGE = 4;
const RGB_MAX = 255;
const DECIMAL_PLACES = 10;
const XREF_ENTRY_BYTES = 11;
const XREF_GENERATION_OFFSET = 9;
const XREF_FREE_GENERATION = 65535;
const XREF_ENTRIES_PER_WRITE = 512;

function point(value) { return value.toFixed(DECIMAL_PLACES).replace(/\.?0+$/u, ""); }
function ref(id) { return `${id} 0 R`; }

function content(geometry, placement) {
    const { red, green, blue } = geometry.background;
    const rgb = [red, green, blue].map((channel) => point(channel / RGB_MAX)).join(" ");
    const paper = [geometry.widthPoints, geometry.heightPoints].map(point).join(" ");
    const image = [placement.widthPoints, 0, 0, placement.heightPoints, placement.leftPoints, placement.bottomPoints].map(point).join(" ");
    return `q\n${rgb} rg\n0 0 ${paper} re f\nQ\nq\n${image} cm\n/Image Do\nQ\n`;
}

function dictionary(raster, length) {
    const { width, height, depth, channels, filter } = raster;
    const colorSpace = channels === 1 ? "DeviceGray" : "DeviceRGB";
    const decode = filter === "FlateDecode"
        ? ` /DecodeParms << /Predictor 15 /Colors ${channels} /BitsPerComponent ${depth} /Columns ${width} >>` : "";
    return `<< /Type /XObject /Subtype /Image /Width ${width} /Height ${height} /ColorSpace /${colorSpace} /BitsPerComponent ${depth} /Filter /${filter}${decode} /Length ${ref(length)} >>`;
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
        await write("%PDF-1.7\n%\xE2\xE3\xCF\xD3\n");
        await object(CATALOG, `<< /Type /Catalog /Pages ${ref(PAGE_TREE)} >>`);
    }

    async function image(id, raster, length) {
        await object(id, `${dictionary(raster, length)}\nstream\n`, false);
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
        const { widthPoints, heightPoints } = geometry;
        await object(pageId, `<< /Type /Page /Parent ${ref(PAGE_TREE)} /MediaBox [0 0 ${point(widthPoints)} ${point(heightPoints)}] /Resources << /XObject << /Image ${ref(rasterId)} >> >> /Contents ${ref(drawing)} >>`);
        const operators = content(geometry, page.placement);
        await object(drawing, `<< /Length ${operators.length} >>\nstream\n${operators}endstream`);
        await withPdfRaster(page, checkpoint, (raster) => image(rasterId, raster, length));
        pages += 1;
    }

    async function finish() {
        if (pages !== expected) { throw new Error("Prepared page count does not match the document plan."); }
        await object(PAGE_TREE, `<< /Type /Pages /Count ${pages} /Kids [`, false);
        for (let id = FIRST_PAGE; id < xref; id += OBJECTS_PER_PAGE) { await write(`${ref(id)}\n`); }
        await write("] >>\nendobj\n");
        const entries = offsets.length;
        await object(xref, `<< /Type /XRef /Size ${entries} /Root ${ref(CATALOG)} /W [1 8 2] /Length ${entries * XREF_ENTRY_BYTES} >>\nstream\n`, false);
        for (let base = 0; base < entries; base += XREF_ENTRIES_PER_WRITE) {
            const count = Math.min(XREF_ENTRIES_PER_WRITE, entries - base);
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
