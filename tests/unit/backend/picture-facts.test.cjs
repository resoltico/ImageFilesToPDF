"use strict";
const assert = require("node:assert/strict");
const { Buffer } = require("node:buffer");
const test = require("node:test");
const { pictureFacts } = require("../../../src/backend/picture-facts.js");
const { jpegStreamEnd } = require("../../../src/backend/jpeg-stream.js");
function reader(bytes) {
    const read = (offset, length) => bytes.subarray(offset, offset + length);
    return { read, scan: read };
}
const jpeg = Buffer.from("ffd8ffe000040102ffda00060001020301ff0002ffd003ffd9", "hex");
test("JPEG qualification distinguishes a whole codestream, trailing data and broken markers", async () => {
    const metadata = { format: "JPEG", gainMap: false };
    const repeated = Buffer.concat([jpeg, jpeg]);
    const damaged = Buffer.from(jpeg);
    damaged[3] = 0xd8;
    assert.deepEqual(await pictureFacts(reader(jpeg), jpeg.length, metadata), { kind: "still", count: 1 });
    assert.deepEqual(await pictureFacts(reader(repeated), repeated.length, metadata),
        { kind: "still", count: 1, primaryEnd: jpeg.length });
    assert.equal((await pictureFacts(reader(damaged), damaged.length, metadata)).kind, "malformed");
    assert.equal((await pictureFacts(reader(jpeg), jpeg.length, { ...metadata, gainMap: true })).kind, "ambiguous");
    for (const size of [1, 2, 3, jpeg.length - 1]) {
        assert.equal((await pictureFacts(reader(jpeg.subarray(0, size)), size, metadata)).kind, "malformed");
    }
});
test("JPEG entropy scanning crosses read boundaries and progressive scans", async () => {
    const start = Buffer.from("ffda000600010203", "hex");
    const entropy = Buffer.alloc(65535, 1);
    const rest = Buffer.from("ff00ffdc00040102ffdd00040102ffffda0006000102030102ffd9", "hex");
    const file = Buffer.concat([start, entropy, rest]);
    assert.equal(await jpegStreamEnd(reader(file), 0, file.length), file.length);
    assert.equal(await jpegStreamEnd(reader(file), 0, file.length - 1), null);
    assert.equal(await jpegStreamEnd(reader(Buffer.from("ffda0001", "hex")), 0, 4), null);
});
function riff(types) {
    const chunk = (entry) => {
        const [type, payload] = typeof entry === "string" ? [entry, Buffer.alloc(0)] : entry;
        const header = Buffer.alloc(8);
        header.write(type);
        header.writeUInt32LE(payload.length, 4);
        return Buffer.concat([header, payload, Buffer.alloc(payload.length % 2)]);
    };
    const file = Buffer.concat([Buffer.from("RIFF\0\0\0\0WEBP"), ...types.map(chunk)]);
    file.writeUInt32LE(file.length - 8, 4);
    return file;
}
test("a WebP canvas, animation and ambiguous structure remain distinct", () => {
    for (const [types, pages, expected] of [
        [["VP8 "], undefined, { kind: "still", count: 1 }],
        [["VP8L"], 1, { kind: "still", count: 1 }],
        [["ANIM", "ANMF", "ANMF"], 2, { kind: "sequence", count: 2 }],
        [["ANIM", "ANMF"], undefined, { kind: "sequence", count: 1 }],
        [["ANIM", "ANMF"], 3, { kind: "ambiguous" }],
        [["ANIM"], undefined, { kind: "ambiguous" }],
        [["VP8 ", "ANIM", "ANMF"], 1, { kind: "ambiguous" }],
        [["VP8 ", "ANMF"], 1, { kind: "ambiguous" }],
        [["VP8L"], 2, { kind: "ambiguous" }],
        [[["VP8 ", Buffer.from([1, 2, 3])], "EXIF"], undefined, { kind: "still", count: 1 }],
        [["VP8 ", "VP8L"], undefined, { kind: "ambiguous" }],
        [["VP8X"], undefined, { kind: "ambiguous" }]
    ]) {
        const bytes = riff(types);
        assert.deepEqual(pictureFacts(reader(bytes), bytes.length, { format: "WebP", pages }), expected);
    }
});
function boxes(types) {
    return Buffer.concat(types.map((type) => Buffer.from(`\0\0\0\x08${type}`)));
}

test("HEIF media tracks cannot be admitted based on a single reported top-level image", () => {
    for (const [types, pages, expected] of [
        [["ftyp", "meta", "mdat"], 1, { kind: "still", count: 1 }],
        [["ftyp", "meta", "mdat"], 2, { kind: "multiple", count: 2 }],
        [["ftyp", "meta"], undefined, { kind: "ambiguous" }],
        [["meta"], 1, { kind: "ambiguous" }],
        [["ftyp", "moov", "mdat"], 1, { kind: "sequence", count: null }],
        [["ftyp", "moov", "mdat"], 3, { kind: "sequence", count: 3 }],
        [["ftyp", "mdat"], 1, { kind: "ambiguous" }]
    ]) {
        const bytes = boxes(types);
        assert.deepEqual(pictureFacts(reader(bytes), bytes.length, { format: "HEIF", pages }), expected);
    }
});

test("TIFF classification requires an affirmative directory count", () => {
    const classify = (pages) => pictureFacts(null, 0, { format: "TIFF", pages });
    assert.deepEqual(classify(1), { kind: "still", count: 1 });
    assert.deepEqual(classify(2), { kind: "multiple", count: 2 });
    assert.deepEqual(classify(undefined), { kind: "ambiguous" });
    assert.deepEqual(pictureFacts(null, 0, { format: "unknown", pages: 1 }), { kind: "ambiguous" });
});
function indexed({ auxiliary = 0x020002, little = false } = {}) {
    const prefix = Buffer.from("ffe200504d504600", "hex");
    const directory = Buffer.alloc(42);
    const word = (offset, value) => (little ? directory.writeUInt16LE(value, offset) : directory.writeUInt16BE(value, offset));
    const long = (offset, value) => (little ? directory.writeUInt32LE(value, offset) : directory.writeUInt32BE(value, offset));
    directory.write(little ? "II" : "MM");
    word(2, 42);
    long(4, 8);
    word(8, 2);
    word(10, 0xb001);
    word(12, 4);
    long(14, 1);
    long(18, 2);
    word(22, 0xb002);
    word(24, 7);
    long(26, 32);
    long(30, 42);
    const entries = Buffer.alloc(32);
    const primarySize = jpeg.length + prefix.length + directory.length + entries.length;
    const set = (offset, value) => (little ? entries.writeUInt32LE(value, offset) : entries.writeUInt32BE(value, offset));
    set(0, 0x030000);
    set(4, primarySize);
    set(16, auxiliary);
    set(20, jpeg.length);
    set(24, primarySize - 10);
    return Buffer.concat([jpeg.subarray(0, 2), prefix, directory, entries, jpeg.subarray(2), jpeg]);
}
test("MPF counts primary images and recognizes only proven auxiliary content", async () => {
    const qualify = async (input, gainMap = false) => (await pictureFacts(reader(input), input.length, { format: "JPEG", gainMap }));
    for (const little of [false, true]) {
        assert.equal((await qualify(indexed({ little }))).kind, "multiple");
    }
    assert.equal((await qualify(indexed({ auxiliary: 0x010001 }))).kind, "auxiliary");
    assert.equal((await qualify(indexed({ auxiliary: 0x010002 }))).kind, "auxiliary");
    const hdr = indexed({ auxiliary: 0 });
    hdr.writeUInt32BE(2000, 56);
    assert.deepEqual(await qualify(hdr, true), { kind: "auxiliary", count: 1, primaryEnd: hdr.length - jpeg.length });
    const earlyEnd = Buffer.from(hdr);
    earlyEnd.writeUInt16BE(0xffd9, hdr.length - jpeg.length - 4);
    assert.equal((await qualify(earlyEnd, true)).kind, "ambiguous");
    assert.equal((await qualify(hdr)).kind, "malformed");
    assert.equal((await qualify(Buffer.concat([hdr, jpeg]), true)).kind, "malformed");
    assert.equal((await qualify(Buffer.concat([indexed(), jpeg]))).kind, "ambiguous");
    const short = Buffer.concat([jpeg.subarray(0, 2), Buffer.from("ffe200064d504600", "hex"), jpeg.subarray(2)]);
    assert.equal((await qualify(short)).kind, "malformed");
    const duplicated = Buffer.concat([hdr.subarray(0, 84), hdr.subarray(2, 84), hdr.subarray(84)]);
    assert.equal((await qualify(duplicated, true)).kind, "ambiguous");
});
test("MPF reads the index within the APP2 payload declared by the segment", async () => {
    const marker = indexed();
    const hold = reader(marker);
    const reads = [];
    const observed = { ...hold, read(offset, length) { reads.push([offset, length]); return hold.read(offset, length); } };
    assert.deepEqual(await pictureFacts(observed, marker.length, { format: "JPEG" }),
        { kind: "multiple", count: 2, primaryEnd: marker.length - jpeg.length });
    assert.deepEqual(reads.filter(([offset]) => offset === 10), [[10, 74]]);
});
test("malformed MPF ranges, counts and byte order are refused", async () => {
    for (const [offset, byte] of [[10, 0], [13, 0], [17, 7], [14, 0x7f], [19, 255], [23, 3], [27, 2],
        [31, 1], [29, 255], [35, 3], [39, 31], [43, 41], [40, 0x7f], [63, 1], [79, 0], [75, 0], [75, 255]]) {
        const fixture = indexed();
        fixture[offset] = byte;
        const proof = await pictureFacts(reader(fixture), fixture.length, { format: "JPEG" });
        assert.equal(proof.kind, "malformed", `MPF byte ${offset}`);
    }
});

test("format-specific bounds refuse missing container bytes or an impossible count", () => {
    const classify = (bytes, format, pages) => pictureFacts(reader(bytes), bytes.length, { format, pages });
    assert.deepEqual(classify(jpeg, "JPEG", 0), { kind: "malformed" });
    assert.deepEqual(pictureFacts(reader(jpeg), -1, { format: "JPEG" }), { kind: "malformed" });
    assert.deepEqual(pictureFacts(reader(jpeg), Infinity, { format: "JPEG" }), { kind: "malformed" });
    assert.throws(() => classify(Buffer.alloc(4), "WebP"), /structure could not be verified/u);
    assert.equal(classify(Buffer.alloc(12), "WebP").kind, "malformed");
    const wrongContainer = riff(["VP8 "]);
    wrongContainer.write("RIFX");
    assert.equal(classify(wrongContainer, "WebP").kind, "malformed");
    const wrongType = riff(["VP8 "]);
    wrongType.write("WAVE", 8);
    assert.equal(classify(wrongType, "WebP").kind, "malformed");
    const wrongSize = riff(["VP8 "]);
    wrongSize.writeUInt32LE(13, 4);
    assert.equal(classify(wrongSize, "WebP").kind, "malformed");
    wrongSize.writeUInt32LE(12, 4);
    wrongSize.writeUInt32LE(1, 16);
    assert.equal(classify(wrongSize, "WebP").kind, "malformed");
});

test("HEIF respects classic, extended and remaining box lengths", () => {
    const classify = (bytes) => pictureFacts(reader(bytes), bytes.length, { format: "HEIF", pages: 1 });
    assert.equal(classify(boxes(["ftyp", "meta"])).kind, "still");
    const extended = Buffer.from("000000016d6574610000000000000010", "hex");
    assert.equal(classify(Buffer.concat([boxes(["ftyp"]), extended])).kind, "still");
    const remainder = Buffer.from("000000006d657461", "hex");
    assert.equal(classify(Buffer.concat([boxes(["ftyp"]), remainder])).kind, "still");
    extended[15] = 15;
    assert.equal(classify(Buffer.concat([boxes(["ftyp"]), extended])).kind, "malformed");
    const oversizedBox = boxes(["ftyp", "meta"]);
    oversizedBox.writeUInt32BE(16, 8);
    assert.equal(classify(oversizedBox).kind, "malformed");
});

test("container scans stop at the record budget before a trailing image or metadata box", () => {
    const beforeLimit = Array(4095).fill("free");
    const boundedWebP = riff([...beforeLimit, "VP8 "]);
    const outsideWebP = riff([...beforeLimit, "EXIF", "VP8 "]);
    assert.deepEqual(pictureFacts(reader(boundedWebP), boundedWebP.length, { format: "WebP" }), { kind: "still", count: 1 });
    assert.deepEqual(pictureFacts(reader(outsideWebP), outsideWebP.length, { format: "WebP" }), { kind: "budget", code: "webp-chunk-budget" });

    const boundedHeif = boxes(["ftyp", ...beforeLimit.slice(1), "meta"]);
    const outsideHeif = boxes(["ftyp", ...beforeLimit, "meta"]);
    assert.deepEqual(pictureFacts(reader(boundedHeif), boundedHeif.length, { format: "HEIF", pages: 1 }), { kind: "still", count: 1 });
    assert.deepEqual(pictureFacts(reader(outsideHeif), outsideHeif.length, { format: "HEIF", pages: 1 }), { kind: "budget", code: "heif-box-budget" });
    const movie = boxes(["ftyp", ...beforeLimit.slice(1), "moov"]);
    assert.deepEqual(pictureFacts(reader(movie), movie.length, { format: "HEIF", pages: 2 }), { kind: "sequence", count: 2 });
    const outsideMovie = boxes(["ftyp", ...beforeLimit, "moov"]);
    assert.deepEqual(pictureFacts(reader(outsideMovie), outsideMovie.length, { format: "HEIF", pages: 2 }), { kind: "budget", code: "heif-box-budget" });
});

test("JPEG marker loops and reads fail closed at their structural boundaries", async () => {
    for (const [hex, expected] of [["ffd80000ffd9", "malformed"], ["ffd8ffe00008ffd9", "malformed"],
        ["ffd8ffe20004aabbffda00040102ffd9", "still"], ["ffd8ffe20006aabbccddffda00040102ffd9", "still"],
        ["ffd8ffffda00040102ffd9", "still"], ["ffd8ffda00040102ffff", "malformed"], ["ffd8ffda00060102ffd9", "malformed"]]) {
        const input = Buffer.from(hex, "hex");
        assert.equal((await pictureFacts(reader(input), input.length, { format: "JPEG" })).kind, expected);
    }
    const brokenScan = Buffer.from("ffd8ffda0004010201ffddffffffd9", "hex");
    assert.equal((await pictureFacts(reader(brokenScan), brokenScan.length, { format: "JPEG" })).kind, "malformed");
    const fill = Buffer.concat([jpeg.subarray(0, 2), Buffer.alloc(4100, 0xff), jpeg.subarray(2)]);
    assert.deepEqual((await pictureFacts(reader(fill), fill.length, { format: "JPEG" })), { kind: "budget", code: "jpeg-header-budget" });
    const file = Buffer.from("ffda00040102ffdd00040102ffff", "hex");
    assert.equal(await jpegStreamEnd(reader(file), 0, file.length), null);
    assert.equal(await jpegStreamEnd(reader(file), 0, 6), null);
    assert.equal(await jpegStreamEnd({ ...reader(jpeg), scan: () => [] }, 8, jpeg.length), null);
    assert.equal(await jpegStreamEnd(reader(Buffer.from("ffda", "hex")), 0, 2), null);
    const invalid = Buffer.from("ffda00040102ffdd000401021234ffd9", "hex");
    assert.equal(await jpegStreamEnd(reader(invalid), 0, invalid.length), null);
    const prefix = Buffer.from("ffda00040102", "hex");
    const ending = Buffer.from("ffd9", "hex");
    const dense = Buffer.concat([prefix, Buffer.alloc(65540, 1), ending]);
    assert.equal(await jpegStreamEnd(reader(dense), 0, dense.length), dense.length);
    const segments = Buffer.from("ffdd0002".repeat(4096), "hex");
    const abuse = Buffer.concat([prefix, segments, ending]);
    assert.deepEqual(await jpegStreamEnd(reader(abuse), 0, abuse.length), { kind: "budget", code: "jpeg-scan-budget" });
    const picture = Buffer.concat([jpeg.subarray(0, 2), abuse]);
    assert.deepEqual(await pictureFacts(reader(picture), picture.length, { format: "JPEG" }), { kind: "budget", code: "jpeg-scan-budget" });
});

test("JPEG scan markers recognize Huffman tables, restart markers and line definitions", async () => {
    for (const [hex, valid] of [
        ["ffda00040102ffc40001ffd9", false],
        ["ffda0004010201ffd702ffd9", true],
        ["ffda0004010201ffffd9", true],
        ["ffda0004010201ffdc000401020506ffd9", true],
        ["ffda000100ffd9", false],
        ["ffda00040102ffdd0002ffd9", true],
        ["ffda00040102ffdd000201d9", false]
    ]) {
        const input = Buffer.from(hex, "hex");
        assert.equal(await jpegStreamEnd(reader(input), 0, input.length), valid ? input.length : null, hex);
    }
});

test("JPEG scans refuse short reads even when an end marker is present", async () => {
    const input = Buffer.from("ffda0004010201ffd9", "hex");
    assert.equal(await jpegStreamEnd(reader(input), 0, input.length + 1), null);
    const head = input.subarray(0, 6);
    const tail = input.subarray(-2);
    const splitMarker = Buffer.concat([head, Buffer.alloc(65535, 1), tail]);
    assert.equal(await jpegStreamEnd(reader(splitMarker), 0, splitMarker.length), splitMarker.length);
});

test("JPEG marker observers get segment bounds before entropy reads and can reject a segment", async () => {
    const input = Buffer.from("ffda0004010201ffd9", "hex");
    const { read } = reader(input);
    const noScan = () => assert.fail("A refused scan must not inspect entropy data.");
    assert.equal(await jpegStreamEnd({ read, scan: noScan }, 0, input.length, (marker, offset, length) => {
        assert.deepEqual([marker, offset, length], [0xda, 0, 4]);
        return false;
    }), null);
    const invalid = Buffer.from("ffda0009010201ffd9", "hex");
    assert.equal(await jpegStreamEnd({ ...reader(invalid), scan: noScan }, 0, invalid.length,
        () => assert.fail("A segment that crosses the boundary must not be reported.")), null);
});

test("JPEG metadata bounds prevent reading past a picture and cap its markers", async () => {
    const head = Buffer.from("ffda00040102ffdd0002", "hex");
    const ending = Buffer.from("ffd9", "hex");
    const allowed = Buffer.concat([head, Buffer.alloc(4096, 0xff), ending]);
    const excessive = Buffer.concat([head, Buffer.alloc(4097, 0xff), ending]);
    assert.equal(await jpegStreamEnd(reader(allowed), 0, allowed.length), allowed.length);
    assert.deepEqual(await jpegStreamEnd(reader(excessive), 0, excessive.length), { kind: "budget", code: "jpeg-fill-budget" });
    const truncated = Buffer.concat([head, Buffer.from("ff", "hex"), ending]);
    const limit = head.length + 1;
    const available = reader(truncated);
    const bounded = (position, length) => {
        assert.ok(position + length <= limit, "a marker read crossed the picture boundary");
        return available.read(position, length);
    };
    assert.equal(await jpegStreamEnd({ read: bounded, scan: bounded }, 0, limit), null);
    assert.equal(await jpegStreamEnd({ read: () => assert.fail("no marker fits"), scan: bounded }, 0, 1), null);
    const many = Buffer.concat([head, Buffer.from("ffdd0002".repeat(4094), "hex"), ending]);
    assert.deepEqual(await jpegStreamEnd(reader(many), 0, many.length), { kind: "budget", code: "jpeg-scan-budget" });
});

test("JPEG segment boundaries separate empty blocks from misplaced MPF signatures", async () => {
    const qualify = async (hex) => {
        const bytes = Buffer.from(hex, "hex");
        return (await pictureFacts(reader(bytes), bytes.length, { format: "JPEG" })).kind;
    };
    assert.equal(await qualify("ffd8ffe00002ffda0004010203ffd9"), "still");
    assert.equal(await qualify("ffd8ffe00002ffd9"), "malformed");
    assert.equal(await qualify("ffd8ffe00004ffd9"), "malformed");
    assert.equal(await qualify("ffd8ffe200024d504600ffd9"), "malformed");
    assert.equal(await qualify("ffd800e00002ffda0004010203ffd9"), "malformed");
    assert.equal(await qualify("00d8ffe00002ffda0004010203ffd9"), "malformed");
    const appWithoutScan = Buffer.from("ffd8ffe200064d504600", "hex");
    const headerOnly = (offset, length) => {
        assert.ok(offset + length <= 6, "An APP2 segment that consumes the file must be refused before interpreting its payload.");
        return appWithoutScan.subarray(offset, offset + length);
    };
    assert.deepEqual(await pictureFacts({ read: headerOnly }, appWithoutScan.length, { format: "JPEG" }), { kind: "malformed" });

    const mpo = indexed();
    mpo[3] = 0xe1;
    assert.equal((await pictureFacts(reader(mpo), mpo.length, { format: "JPEG" })).kind, "still");
    mpo[3] = 0xe2;
    mpo[6] = 0x58;
    assert.equal((await pictureFacts(reader(mpo), mpo.length, { format: "JPEG" })).kind, "still");
});

test("JPEG marker qualification stops before the marker beyond its scan limit", async () => {
    const start = Buffer.from("ffd8", "hex");
    const scan = Buffer.from("ffda0004010203ffd9", "hex");
    for (const [fill, expected] of [[4095, "still"], [4096, "budget"]]) {
        const bytes = Buffer.concat([start, Buffer.alloc(fill, 0xff), scan]);
        assert.equal((await pictureFacts(reader(bytes), bytes.length, { format: "JPEG" })).kind, expected);
    }
});

test("MPF rejects invalid auxiliary boundaries and permits a minimal marker pair", async () => {
    const classify = (bytes, gainMap) => pictureFacts(reader(bytes), bytes.length, { format: "JPEG", gainMap });
    const overlap = indexed();
    overlap.writeUInt32BE(overlap.length, 56);
    assert.deepEqual(await classify(overlap), { kind: "malformed" });
    assert.deepEqual(await classify(overlap, true), { kind: "malformed" });

    const badStart = indexed();
    badStart[badStart.length - jpeg.length] = 0;
    assert.deepEqual(await classify(badStart), { kind: "malformed" });
    const badEnd = indexed();
    badEnd.writeUInt32BE(jpeg.length - 2, 72);
    assert.deepEqual(await classify(badEnd), { kind: "malformed" });

    const minimal = Buffer.concat([indexed().subarray(0, -jpeg.length), Buffer.from("ffd8ffd9", "hex")]);
    minimal.writeUInt32BE(4, 72);
    assert.equal((await classify(minimal)).kind, "multiple");
});

function mpfEnvelope({ directory = 8, entries = 2, index = directory + 2 + entries * 12,
    count = 2, missing = 0, tails = 1, stretch = false } = {}) {
    const payload = Buffer.alloc(Math.max(directory + 2 + entries * 12, index + (tails + 1) * 16 - missing));
    payload.write("MM");
    payload.writeUInt16BE(42, 2);
    payload.writeUInt32BE(directory, 4);
    payload.writeUInt16BE(entries, directory);
    const start = directory + 2;
    payload.writeUInt16BE(0xb001, start);
    payload.writeUInt16BE(4, start + 2);
    payload.writeUInt32BE(1, start + 4);
    payload.writeUInt32BE(count, start + 8);
    payload.writeUInt16BE(0xb002, start + 12);
    payload.writeUInt16BE(7, start + 14);
    payload.writeUInt32BE(count * 16, start + 16);
    payload.writeUInt32BE(index, start + 20);
    const app = Buffer.from("ffe200004d504600", "hex");
    app.writeUInt16BE(payload.length + 6, 2);
    const primarySize = jpeg.length + app.length + payload.length;
    payload.writeUInt32BE(stretch ? 1 : primarySize, index + 4);
    for (let part = 0; part < tails; part += 1) {
        const record = index + (part + 1) * 16;
        payload.writeUInt32BE(stretch && part === 0 ? tails * jpeg.length : jpeg.length, record + 4);
        payload.writeUInt32BE(primarySize + part * jpeg.length - 10, record + 8);
    }
    return Buffer.concat([jpeg.subarray(0, 2), app, payload, jpeg.subarray(2), ...Array(tails).fill(jpeg)]);
}

test("MPF rejects directory and record bounds independently", async () => {
    const classify = (bytes) => pictureFacts(reader(bytes), bytes.length, { format: "JPEG" });
    assert.equal((await classify(mpfEnvelope())).kind, "multiple");
    for (const options of [{ directory: 6, entries: 6 }, { count: 0 }, { entries: 3, index: 34 }, { missing: 1 }]) {
        assert.deepEqual(await classify(mpfEnvelope(options)), { kind: "malformed" }, JSON.stringify(options));
    }
    const partialTags = mpfEnvelope({ missing: 1 });
    partialTags.writeUInt16BE(5, 18);
    assert.deepEqual(await classify(partialTags), { kind: "malformed" });
    for (const tag of [20, 32]) {
        const wrongTag = mpfEnvelope();
        wrongTag[tag] = 0xc0;
        assert.deepEqual(await classify(wrongTag), { kind: "malformed" });
    }
});

test("gain-map recovery requires exactly one auxiliary record", async () => {
    const bytes = mpfEnvelope({ count: 3, tails: 2, stretch: true });
    assert.deepEqual(await pictureFacts(reader(bytes), bytes.length, { format: "JPEG", gainMap: true }), { kind: "malformed" });
});

test("a too-short JPEG segment is refused before scanning bytes within its length field", async () => {
    const bytes = Buffer.from("ffd8ffe00001ffd9", "hex");
    const { read, scan } = reader(bytes);
    const offsets = [];
    const observed = { scan, read(offset, length) { offsets.push(offset); return read(offset, length); } };
    assert.deepEqual(await pictureFacts(observed, bytes.length, { format: "JPEG" }), { kind: "malformed" });
    assert.ok(!offsets.includes(5));
});

test("an HEIF scan cannot accept earlier metadata with a box still outside its budget", () => {
    const bytes = boxes(["ftyp", "meta", ...Array(4095).fill("free")]);
    assert.deepEqual(pictureFacts(reader(bytes), bytes.length, { format: "HEIF", pages: 1 }), { kind: "budget", code: "heif-box-budget" });
    assert.deepEqual(pictureFacts(null, -1, { format: "TIFF", pages: 1 }), { kind: "malformed" });
});
