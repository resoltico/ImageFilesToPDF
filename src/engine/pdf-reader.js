"use strict";

const { open } = require("node:fs/promises");
const { Buffer } = require("node:buffer");
const { createHash } = require("node:crypto");
const { Readable } = require("node:stream");
const { pipeline } = require("node:stream/promises");
const { createInflate } = require("node:zlib");
const { matchesArtifact } = require("../core/artifacts.js");
const { OperationError } = require("../core/errors.js");
const { message } = require("../core/messages.js");
const { invalidPdf } = require("../core/pdf-validation.js");
const { MAX_EMBEDDED_PIXELS, POINTS_PER_INCH } = require("../core/limits.js");
const { pdfEntryFacts, BIGINT } = require("./filesystem.js");
const { useFileHandle, isFileIOError } = require("./file-handles.js");
const { jpegStreamFacts } = require("./pdf-raster.js");
const { HEADER, CATALOG, PAGE_TREE, PROFILE, GRAY_PROFILE, FIRST_PAGE, OBJECTS_PER_PAGE, XREF_ENTRY_BYTES, XREF_GENERATION_OFFSET,
    XREF_FREE_GENERATION, XREF_ENTRIES_PER_BLOCK, SRGB, ICC_DICTIONARY, GRAY_SRGB, GRAY_DICTIONARY,
    ref, paperOf, pageContent, imageDictionary } = require("./pdf-profile.js");

const TEXT_LIMIT = 512;
const STREAM_BLOCK = 65536;
const MAX_PREDICTOR = 4;
const WORD_BITS = 8;
const USHORT_BITS = 16;
const RGB_CHANNELS = 3;
const ZERO_OFFSET = 0n;
const DRAWING_INDEX = 1;
const IMAGE_INDEX = 2;
const LENGTH_INDEX = 3;
const PAGE_DICTIONARY = /^<< \/Type \/Page \/Parent 2 0 R \/MediaBox \[0 0 (?<width>\d+(?:\.\d+)?) (?<height>\d+(?:\.\d+)?)\] \/Resources << \/XObject << \/Image (?<image>\d+) 0 R >> \/ColorSpace << \/PageRGB \[\/ICCBased 3 0 R\] >> >> \/Contents (?<drawing>\d+) 0 R >>$/u;
const PAGE_CONTENT = /^q\n\/PageRGB cs\n(?<r>\d+(?:\.\d+)?) (?<g>\d+(?:\.\d+)?) (?<b>\d+(?:\.\d+)?) scn\n0 0 (?<pw>\d+(?:\.\d+)?) (?<ph>\d+(?:\.\d+)?) re f\nQ\nq\n(?<w>\d+(?:\.\d+)?) 0 0 (?<h>\d+(?:\.\d+)?) (?<x>\d+(?:\.\d+)?) (?<y>\d+(?:\.\d+)?) cm\n\/Image Do\nQ\n$/u;
const IMAGE_FIELDS = /^<< \/Type \/XObject \/Subtype \/Image \/Width (?<width>\d+) \/Height (?<height>\d+) \/ColorSpace (?<color>\/DeviceGray|\/DeviceRGB|\[\/ICCBased [34] 0 R\]) \/BitsPerComponent (?<depth>8|16) \/Filter \/(?<filter>DCTDecode|FlateDecode) /u;
const DCT = "DCTDecode";

function check(condition, path) {
    if (!condition) { throw invalidPdf("pdfReadbackInvalid", { path }); }
}

function defer(path) { return new OperationError(message("pdfReadbackUnverified", { path })); }

function byteReader(handle, size, path, checkpoint) {
    return async (offset, length) => {
        check(Number.isSafeInteger(offset) && offset >= 0 && length >= 0 && length <= size - offset, path);
        const data = Buffer.alloc(length);
        let received = 0;
        while (received < length) {
            checkpoint();
            const { bytesRead } = await handle.read(data, received, length - received, offset + received);
            if (!bytesRead) { throw defer(path); }
            received += bytesRead;
        }
        return data;
    };
}

function cursorAt(read, limit, path, initial) {
    let offset = initial;
    return {
        offset: () => offset,
        skip(length) {
            // Callers supply literal lengths or lengths already checked when parsed.
            check(length <= limit - offset, path);
            offset += length;
        },
        async bytes(length) {
            const from = offset;
            this.skip(length);
            return await read(from, length);
        },
        async line() {
            const bytes = await read(offset, Math.min(TEXT_LIMIT, limit - offset));
            const end = bytes.indexOf("\n");
            check(end >= 0, path);
            offset += end + 1;
            return bytes.toString("latin1", 0, end);
        },
        async text(expected) {
            const actual = await this.bytes(expected.length);
            check(actual.toString("latin1") === expected, path);
        }
    };
}

async function readXref(read, size, path) {
    const tail = await read(Math.max(0, size - TEXT_LIMIT), Math.min(TEXT_LIMIT, size));
    const match = /\nstartxref\n(?<xref>\d+)\n%%EOF\n$/u.exec(tail.toString("latin1"));
    check(match, path);
    const start = Number(match.groups.xref);
    const cursor = cursorAt(read, size, path, start);
    const header = /^(?<id>\d+) 0 obj$/u.exec(await cursor.line());
    check(header, path);
    const id = Number(header.groups.id);
    const pages = (id - FIRST_PAGE) / OBJECTS_PER_PAGE;
    const entries = id + 1;
    check(Number.isSafeInteger(pages) && pages > 0 && entries <= Math.floor(size / XREF_ENTRY_BYTES), path);
    await cursor.text(`<< /Type /XRef /Size ${entries} /Root ${ref(CATALOG)} /W [1 8 2] /Length ${entries * XREF_ENTRY_BYTES} >>\nstream\n`);
    const table = cursor.offset();
    cursor.skip(entries * XREF_ENTRY_BYTES);
    await cursor.text(`\nendstream\nendobj\nstartxref\n${start}\n%%EOF\n`);
    check(cursor.offset() === size, path);
    const cache = { base: -1, block: null };
    async function entry(index) {
        // The caller supplies a fixed object ID or one derived from the validated page count.
        const first = index - index % XREF_ENTRIES_PER_BLOCK;
        if (cache.base !== first) {
            const block = await read(table + first * XREF_ENTRY_BYTES, Math.min(XREF_ENTRIES_PER_BLOCK, entries - first) * XREF_ENTRY_BYTES);
            Object.assign(cache, { base: first, block });
        }
        const { base, block } = cache;
        const indexInBlock = (index - base) * XREF_ENTRY_BYTES;
        return { kind: block[indexInBlock], position: block.readBigUInt64BE(indexInBlock + 1),
            generation: block.readUInt16BE(indexInBlock + XREF_GENERATION_OFFSET) };
    }
    const free = await entry(0);
    check(free.kind === 0 && free.position === ZERO_OFFSET && free.generation === XREF_FREE_GENERATION, path);
    async function offset(index) {
        const item = await entry(index);
        check(item.kind === 1 && item.generation === 0 && item.position <= BigInt(start), path);
        return Number(item.position);
    }
    check(await offset(id) === start, path);
    return { start, pages, offset };
}

function bodyBlock(read, start, length, offset) {
    return read(start + offset, Math.min(STREAM_BLOCK, length - offset));
}

async function* bodyChunks(read, start, length, hash) {
    for (let offset = 0; offset < length; offset += STREAM_BLOCK) {
        const bytes = await bodyBlock(read, start, length, offset);
        hash?.update(bytes);
        yield bytes;
    }
}

async function pngStream({ read, path }, { start, length }, raster, hash) {
    const row = 1 + raster.width * raster.channels * (raster.depth / WORD_BITS);
    const expected = row * raster.height;
    const inflate = createInflate();
    let position = 0;
    let sourceFailure = null;
    const source = Readable.from(bodyChunks(read, start, length, hash)).on("error", (error) => { sourceFailure = error; });
    try {
        await pipeline(source, inflate, async (decoded) => {
            for await (const chunk of decoded) {
                check(chunk.length <= expected - position, path);
                for (let marker = (row - position % row) % row; marker < chunk.length; marker += row) {
                    check(chunk[marker] <= MAX_PREDICTOR, path);
                }
                position += chunk.length;
            }
        });
    } catch (error) {
        if (sourceFailure && error.code === "ABORT_ERR" && sourceFailure.code !== "ABORT_ERR") { throw sourceFailure; }
        if (["Z_DATA_ERROR", "Z_BUF_ERROR", "Z_NEED_DICT"].includes(error.code)) { throw invalidPdf("pdfReadbackInvalid", { path }, error); }
        throw error;
    }
    check(position === expected && inflate.bytesWritten === length, path);
}

async function imageStream(io, bounds, raster, expected) {
    const { read, path } = io;
    const { start, length } = bounds;
    const hash = expected ? createHash("sha256") : null;
    let metadata = null;
    if (raster.filter === DCT) {
        const facts = await jpegStreamFacts(io, start, length);
        if (facts?.kind === "budget") { throw defer(path); }
        check(facts && facts.width === raster.width && facts.height === raster.height &&
            facts.depth === raster.depth && facts.channels === raster.channels, path);
        ({ metadata } = facts);
        if (hash) {
            for (let offset = 0; offset < length; offset += STREAM_BLOCK) {
                hash.update(await bodyBlock(read, start, length, offset));
            }
        }
    } else { await pngStream(io, bounds, raster, hash); }
    if (expected) {
        check(["width", "height", "depth", "channels", "filter"].every((key) => expected[key] === raster[key]) &&
            expected.srgb === raster.srgb && expected.graySrgb === raster.graySrgb && hash.digest("hex") === expected.digest, path);
    }
    return metadata;
}

function imageFields(line, lengthId, path) {
    const fields = IMAGE_FIELDS.exec(line)?.groups;
    check(fields, path);
    const { filter, color } = fields;
    const graySrgb = color === `[/ICCBased ${ref(GRAY_PROFILE)}]`;
    const raster = { filter, width: Number(fields.width), height: Number(fields.height), depth: Number(fields.depth),
        channels: color === "/DeviceGray" || graySrgb ? 1 : RGB_CHANNELS, srgb: color === `[/ICCBased ${ref(PROFILE)}]`, graySrgb };
    check(raster.width > 0 && raster.height > 0 && raster.width * raster.height <= MAX_EMBEDDED_PIXELS &&
        (filter === DCT ? raster.depth === WORD_BITS : [WORD_BITS, USHORT_BITS].includes(raster.depth)) &&
        line === imageDictionary(raster, lengthId), path);
    return raster;
}

function validateDrawing(operators, paper, path) {
    const data = PAGE_CONTENT.exec(operators)?.groups;
    check(data && data.pw === paper.width && data.ph === paper.height, path);
    const { r: red, g: green, b: blue, pw: pageWidth, ph: pageHeight, w: width, h: height, x: left, y: bottom } =
        Object.fromEntries(Object.entries(data).map(([key, value]) => [key, Number(value)]));
    // The writer quantizes coordinates to ten decimal places independently.
    const coordinateTolerance = 0.0000000002;
    check([red, green, blue].every((channel) => channel <= 1) &&
        [pageWidth, pageHeight, width, height, left, bottom].every(Number.isFinite) &&
        pageWidth > 0 && pageHeight > 0 && width > 0 && height > 0 &&
        left + width <= pageWidth + coordinateTolerance && bottom + height <= pageHeight + coordinateTolerance, path);
    return { pageWidth, pageHeight, width, height, left, bottom };
}

async function readPageDrawing({ cursor, object, io, expectation }, id, expected) {
    const { path } = io;
    const drawing = id + DRAWING_INDEX, image = id + IMAGE_INDEX;
    await object(id);
    const paper = PAGE_DICTIONARY.exec(await cursor.line())?.groups;
    check(paper && Number(paper.image) === image && Number(paper.drawing) === drawing, path);
    await cursor.text("endobj\n");
    await object(drawing);
    const operatorsLength = Number(/^<< \/Length (?<length>\d+) >>$/u.exec(await cursor.line())?.groups.length);
    check(operatorsLength > 0 && operatorsLength <= TEXT_LIMIT, path);
    await cursor.text("stream\n");
    const operators = (await cursor.bytes(operatorsLength)).toString("latin1");
    const placement = validateDrawing(operators, paper, path);
    if (expected) {
        const geometry = expected.geometry ?? expectation.geometry;
        check(`${paper.width} ${paper.height}` === paperOf(geometry) &&
            operators === pageContent(geometry, expected.placement), path);
    }
    await cursor.text("endstream\nendobj\n");
    return placement;
}

function metadataDisposition(treatment, outputMetadata) {
    const { jpegMetadata = [], ...source } = treatment;
    const markers = ["exif", "xmp", "comment"].map((kind) => {
        let disposition = "unknown";
        if (source.format === "JPEG" && outputMetadata) {
            const present = jpegMetadata.includes(kind);
            if (!outputMetadata.has(kind)) { disposition = present ? "removed" : "absent"; }
            else if (present && source.embedding === "unchanged-primary-jpeg") { disposition = "byte-equal"; }
        }
        return [kind, disposition];
    });
    return { ...source, metadata: { iptc: "unknown", gps: "unknown", ...Object.fromEntries(markers) } };
}

function measuredPage(index, placement, raster, { ceiling, expected, metadata }) {
    const horizontal = raster.width * POINTS_PER_INCH / placement.width;
    const vertical = raster.height * POINTS_PER_INCH / placement.height;
    const rgbSpace = raster.srgb ? "ICCBased-sRGB" : "DeviceRGB";
    const graySpace = raster.graySrgb ? "ICCBased-gray-sRGB" : "DeviceGray";
    return { sourceIndex: index, placement, width: raster.width, height: raster.height, depth: raster.depth,
        colorSpace: raster.channels === 1 ? graySpace : rgbSpace,
        effectivePpi: { horizontal, vertical }, rasterBudgetLimited: expected.placement.rasterBudgetLimited === true,
        samplingBounds: { width: expected.placement.widthPixels, height: expected.placement.heightPixels },
        oneSampleFloor: { horizontal: raster.width === 1 && horizontal > ceiling, vertical: raster.height === 1 && vertical > ceiling },
        treatment: expected.treatment ? metadataDisposition(expected.treatment, metadata) : null };
}

async function readPage(state, id, index) {
    const { cursor, object, xref, io, expectation } = state;
    const { path } = io;
    const image = id + IMAGE_INDEX, lengthId = id + LENGTH_INDEX;
    const expected = expectation?.pages[index];
    const placement = await readPageDrawing(state, id, expected);
    await object(image);
    const raster = imageFields(await cursor.line(), lengthId, path);
    await cursor.text("stream\n");
    const start = cursor.offset();
    const lengthOffset = await xref.offset(lengthId);
    const end = "\nendstream\nendobj\n";
    const length = lengthOffset - start - end.length;
    check(length > 0, path);
    cursor.skip(length);
    await cursor.text(end);
    await object(lengthId);
    await cursor.text(`${length}\nendobj\n`);
    const metadata = await imageStream(io, { start, length }, raster, expected);
    if (state.facts) {
        const ceiling = (expected.geometry ?? expectation.geometry).resolutionLimit;
        state.facts.push(measuredPage(index, placement, raster, { ceiling, expected, metadata }));
    }
}

async function requireProfile(read, size, path) {
    const signature = (await read(0, Math.min(HEADER.length, size))).toString("latin1");
    if (signature !== HEADER) {
        const markerOffset = HEADER.lastIndexOf("%ImageFilesToPDF:");
        check(signature.slice(markerOffset) !== HEADER.slice(markerOffset), path);
        throw defer(path);
    }
}

async function inspect({ handle, size, path, checkpoint }, expectation, facts) {
    const read = byteReader(handle, size, path, checkpoint);
    await requireProfile(read, size, path);
    const xref = await readXref(read, size, path);
    const cursor = cursorAt(read, xref.start, path, HEADER.length);
    async function object(id) {
        check(await xref.offset(id) === cursor.offset(), path);
        await cursor.text(`${id} 0 obj\n`);
    }
    if (expectation) { check(xref.pages === expectation.pages.length, path); }
    await object(CATALOG);
    await cursor.text(`<< /Type /Catalog /Pages ${ref(PAGE_TREE)} >>\nendobj\n`);
    async function profile(id, dictionary, bytes) {
        await object(id);
        await cursor.text(`${dictionary}\nstream\n`);
        check((await cursor.bytes(bytes.length)).equals(bytes), path);
        await cursor.text("\nendstream\nendobj\n");
    }
    await profile(PROFILE, ICC_DICTIONARY, SRGB);
    await profile(GRAY_PROFILE, GRAY_DICTIONARY, GRAY_SRGB);
    const state = { cursor, object, xref, io: { handle, read, checkpoint, path }, expectation, facts };
    for (let index = 0; index < xref.pages; index += 1) {
        await readPage(state, FIRST_PAGE + index * OBJECTS_PER_PAGE, index);
    }
    await object(PAGE_TREE);
    await cursor.text(`<< /Type /Pages /Count ${xref.pages} /Kids [\n`);
    for (let index = 0; index < xref.pages; index += 1) {
        await cursor.text(`${ref(FIRST_PAGE + index * OBJECTS_PER_PAGE)}\n`);
    }
    await cursor.text("] >>\nendobj\n");
    check(cursor.offset() === xref.start, path);
    return xref.pages;
}

async function readOwnedPdf(handle, { path, observed, expectation, checkpoint, verifiedPages }) {
    return await useFileHandle(handle, path, "validation", async () => {
        function verify(stats) {
            if (!matchesArtifact(pdfEntryFacts(stats), observed)) { throw defer(path); }
        }
        verify(await handle.stat(BIGINT));
        try {
            const facts = verifiedPages && expectation ? [] : null;
            const pages = await inspect({ handle, size: observed.size, path, checkpoint }, expectation, facts);
            verify(await handle.stat(BIGINT));
            if (facts) { verifiedPages(facts); }
            return pages;
        } catch (error) {
            verify(await handle.stat(BIGINT));
            throw error;
        }
    });
}

async function readStagedPdf(path, observed, expectation, { checkpoint, verifiedPages }) {
    try {
        const handle = await open(path, "r");
        return await readOwnedPdf(handle, { path, observed, expectation, checkpoint, verifiedPages });
    } catch (cause) {
        if (!isFileIOError(cause)) { throw cause; }
        throw new OperationError(message("pdfReadbackUnverified", { path }), { cause,
            diagnostic: { path, code: cause.code, message: cause.message } });
    }
}

module.exports = { readStagedPdf };
