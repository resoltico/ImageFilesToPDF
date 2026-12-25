"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { Buffer } = require("node:buffer");
const { conversionOperations, inspectCaptured } = require("../ports/fake-job.cjs");
const { inspectCandidates } = require("../../../src/application/source-inspection.js");
const { renderDiagnostic } = require("../../../src/core/messages.js");
const { OperationError } = require("../../../src/core/errors.js");

const TOOL = "/tools/vipsheader";
const tools = { vipsheader: TOOL };
const { changedSourceIssue } = require("../../../src/core/source-policy.js");
const JPEG_PREFIX = Buffer.from("ffd8ff", "hex");
const jpeg = "/images/one.jpg";
const png = "/images/two.png";
const another = "/images/three.jpg";
const fields = { width: "64", height: "48", bands: "3", "vips-loader": "jpegload", interpretation: "srgb", format: "uchar" };

function headers(paths, optional = {}) {
    return paths.map((file) => {
        const prefix = paths.length === 1 ? "" : `${file}: `;
        const required = { ...fields, "vips-loader": file.endsWith(".png") ? "pngload" : "jpegload" };
        return [`${file}: 64x48 uchar, 3 bands, srgb`,
            ...Object.entries({ ...required, ...optional[file] }).map(([key, value]) => `${prefix}${key}: ${value}`)].join("\n");
    }).join("\n");
}

function fixture(paths, options = {}) {
    const commands = [], counts = [], events = [];
    const progress = {
        expect: (payload) => events.push(["expect", payload]),
        checking: (...args) => events.push(["checking", ...args])
    };
    const sources = {
        facts: (path) => ({ identity: path, version: "1", size: "30" }),
        readable: () => true,
        verifyCaptured: () => undefined,
        prefix: options.prefix ?? ((file) => file.endsWith(".png") ? Buffer.from("89504e470d0a1a0a", "hex") : JPEG_PREFIX),
        pictures: options.pictures ?? (() => ({ kind: "still", count: 1 })),
        pngPictures(path) { counts.push(path); return options.pngPictures ? options.pngPictures() : { kind: "still", count: 1 }; }
    };
    const selection = { images: paths.map((path) => ({ path })), rejected: [] };
    const operations = {
        toolPath: (file) => file,
        fits: options.fits ?? (() => true),
        run(argv, label) {
            commands.push([label, ...argv]);
            return options.read(argv[1], argv.slice(2));
        }
    };
    return { commands, events, counts, inspect: async () => (await inspectCandidates(conversionOperations(operations, tools), selection, { sources, progress, order: "given" })), operations, sources };
}

test("headers confirm just the reported optional fields in their original order across bounded batches", async () => {
    const initial = { [jpeg]: { orientation: "1" }, [png]: { orientation: "1", "n-pages": "1", "icc-profile-data": "tag" } };
    const { commands, events, counts, inspect } = fixture([jpeg, png, another], {
        fits: (argv) => argv.length <= (argv.includes("-a") ? 4 : 5),
        read(flag, args) {
            if (flag === "-a") { return headers(args, initial); }
            return { orientation: "6\n8\n", "n-pages": "1\n", "icc-profile-data": "profile\n",
                format: args.slice(1).map(() => "uchar").join("\n") }[args[0]];
        }
    });
    const result = await inspect();
    assert.deepEqual(result.images.map(({ path, admission }) => [path, admission.image.orientation, admission.image.icc]), [
        [jpeg, 6, false], [png, 8, true], [another, 1, false]
    ]);
    assert.deepEqual(result.rejected, []);
    assert.deepEqual(counts, [png]);
    assert.deepEqual(commands, [
        ["checking image headers", TOOL, "-a", jpeg, png],
        ["checking optional image metadata", TOOL, "-f", "orientation", jpeg, png],
        ["checking optional image metadata", TOOL, "-f", "n-pages", png],
        ["checking optional image metadata", TOOL, "-f", "icc-profile-data", png],
        ["checking optional image metadata", TOOL, "-f", "format", jpeg, png],
        ["checking image headers", TOOL, "-a", another],
        ["checking optional image metadata", TOOL, "-f", "format", another]
    ]);
    assert.deepEqual(events, [
        ["expect", { units: 3, images: 3 }],
        ["checking", 0, 3, "progressCheckingAccess"], ["checking", 0, 3],
        ["checking", 2, 3], ["checking", 3, 3]
    ]);
});

test("malformed combined dumps batch the required scalar fields and confirm optional fields separately", async () => {
    const { inspect, commands } = fixture([jpeg], {
        read(flag, args) {
            if (flag === "-a") { throw new OperationError("Ambiguous metadata"); }
            if (args[0] === "orientation") { return "6\n"; }
            if (args[0] === "format") { return "uchar\n"; }
            if (args[0] === "width") { return " 64\r\n48\r\n3\r\njpegload\r\nsrgb\r\n"; }
            throw new OperationError(`vips_image_get: field "${args[0]}" not found`);
        }
    });
    const result = await inspect();
    const { width, height, bands, orientation, format, interpretation } = result.images[0].admission.image;
    assert.deepEqual([width, height, bands, orientation, format, interpretation], [48, 64, 3, 6, "JPEG", "srgb"]);
    assert.deepEqual(commands, [
        ["checking image headers", TOOL, "-a", jpeg],
        ["checking the image header", TOOL, "-a", jpeg],
        ["checking image metadata", TOOL, "-f", "width", "-f", "height", "-f", "bands", "-f", "vips-loader", "-f", "interpretation", jpeg],
        ...["orientation", "n-pages", "icc-profile-data"].map((field) => ["checking optional image metadata", TOOL, "-f", field, jpeg]),
        ["checking optional image metadata", "/tools/vipsheader", "-f", "format", "/images/one.jpg"]
    ]);
});

test("fallback reads required fields separately only when the full command exceeds the argument budget", async () => {
    const received = [];
    const { inspect, commands } = fixture([jpeg], {
        fits(argv) { received.push(argv); return argv.length <= 4; },
        read(flag, args) {
            if (flag === "-a") { throw new OperationError("Ambiguous metadata"); }
            assert.deepEqual(args.slice(1), [jpeg]);
            const [field] = args;
            if (Object.hasOwn(fields, field)) { return `${fields[field]}\n`; }
            throw new OperationError(`vips_image_get: field "${field}" not found`);
        }
    });
    const result = await inspect();
    const { width, height, bands, orientation, format, interpretation } = result.images[0].admission.image;
    assert.deepEqual([width, height, bands, orientation, format, interpretation], [64, 48, 3, 1, "JPEG", "srgb"]);
    assert.deepEqual(received.filter((argv) => argv.length > 4), [
        [TOOL, "-f", "width", "-f", "height", "-f", "bands", "-f", "vips-loader", "-f", "interpretation", jpeg]
    ]);
    assert.deepEqual(commands.filter(([label]) => label === "checking image metadata"),
        ["width", "height", "bands", "vips-loader", "interpretation"].map((field) => ["checking image metadata", TOOL, "-f", field, jpeg]));
});

test("header faults and content refusals retain their types, command and diagnostics", async () => {
    const cause = new OperationError("Decoder diagnostic", {
        command: "native header output", issues: [{ code: "damaged", message: "bad header", diagnostic: { detail: "truncated data" } }]
    });
    const bad = fixture([jpeg], { read() { throw cause; } });
    const result = await bad.inspect();
    assert.deepEqual(result.rejected[0], {
        path: jpeg, name: "one.jpg", code: "damaged", stage: "inspection", reason: "This image is damaged or incomplete. Export a fresh copy as PNG or JPEG and try again.", messageId: "sourceDamaged", messageParams: {},
        diagnostic: { detail: "truncated data", message: "Decoder diagnostic", command: "native header output" }
    });
    await assert.rejects(() => inspectCaptured({ conversion: conversionOperations(bad.operations, tools), sources: bad.sources }, { path: jpeg, prefix: JPEG_PREFIX }, "/selected.jpg"),
        (error) => error.message === "/selected.jpg: This image is damaged or incomplete. Export a fresh copy as PNG or JPEG and try again." && error.issues[0].source === "/selected.jpg");

    const fault = new TypeError("unexpected port failure");
    const broken = fixture([jpeg], { read() { throw fault; } });
    await assert.rejects(() => inspectCaptured({ conversion: conversionOperations(broken.operations, tools), sources: broken.sources }, { path: jpeg, prefix: JPEG_PREFIX }, jpeg), (error) => error === fault);
});

test("unknown-format admission reads a bounded prefix tied to the same observed file", async () => {
    const read = () => { throw new OperationError('VipsForeignLoad: "input" is not a known file format'); };
    const inputs = ["/images/unknown-header.tif", "/images/text.png", "/images/changed.png"];
    const checked = [];
    const { inspect } = fixture(inputs, {
        read,
        prefix(file, facts) {
            checked.push([file, facts.identity, facts.version]);
            if (file === inputs[2]) { throw new OperationError("Changed source.", { issues: [changedSourceIssue(file)] }); }
            return Buffer.from(file === inputs[0] ? "49492a00" : "74657874", "hex");
        }
    });
    const result = await inspect();
    assert.deepEqual(checked.slice(0, inputs.length), inputs.map((file) => [file, file, "1"]));
    assert.deepEqual(result.rejected.map(({ path, code }) => [path, code]), [
        [inputs[0], "not-an-image"], [inputs[1], "unsupported-content"], [inputs[2], "changed"]
    ]);
    assert.deepEqual(result.images, []);
});

test("non-raster content never becomes an argument to a native reader", async () => {
    const { inspect, commands } = fixture([jpeg], {
        prefix: () => Buffer.from("Plain text in a file named .jpg"),
        read() { assert.fail("A native reader received a non-raster source."); }
    });
    const result = await inspect();
    assert.deepEqual(result.rejected.map(({ code }) => code), ["unsupported-content"]);
    assert.deepEqual(commands, []);
});

test("an unreadable signature does not prevent inspection of a readable sibling", async () => {
    const { inspect, commands } = fixture([jpeg, png], {
        prefix(file) {
            if (file === jpeg) { throw new OperationError("Signature read failed."); }
            return Buffer.from("89504e470d0a1a0a", "hex");
        },
        read: (flag, args) => flag === "-a" ? headers(args) : "uchar"
    });
    const result = await inspect();
    assert.deepEqual(result.rejected.map(({ path, code }) => [path, code]), [[jpeg, "unexaminable"]]);
    assert.deepEqual(result.images.map(({ path }) => path), [png]);
    assert.deepEqual(commands, [["checking image headers", TOOL, "-a", png], ["checking optional image metadata", TOOL, "-f", "format", png]]);
});

test("a timed-out native reader refuses the source without trying scalar probes", async () => {
    const { inspect, commands } = fixture([jpeg], {
        read() { throw new OperationError("Native command took too long.", { issues: [{ code: "native-timeout" }] }); }
    });
    const { rejected } = await inspect();
    assert.deepEqual(rejected.map(({ code, reason }) => [code, reason]),
        [["native-timeout", "Checking this image took too long. Try again or export a smaller still image."]]);
    assert.deepEqual(commands.map(([, , option]) => option), ["-a", "-a"]);
});

test("unknown-format capture inspection classifies the already captured bytes", async () => {
    const fixtureWithBadHeader = fixture([jpeg], {
        read() { throw new OperationError('VipsForeignLoad: "private" is not a known file format'); },
        prefix() { assert.fail("Capture inspection opened another prefix handle."); }
    });
    const { operations, sources } = fixtureWithBadHeader;
    const captured = { path: "/private", prefix: Buffer.from("ffd8ff", "hex") };
    await assert.rejects(() => inspectCaptured({ conversion: conversionOperations(operations, tools), sources }, captured, jpeg), (error) =>
        error.issues[0].source === jpeg && error.issues[0].code === "not-an-image");
});

test("inspection reports JPEG header budget exhaustion and confirms frame agreement before preserving the source", async () => {
    const read = (flag, args) => flag === "-a" ? headers(args) : "uchar";
    const limited = await fixture([jpeg], { read, pictures: () => ({ kind: "budget", code: "jpeg-header-budget" }) }).inspect();
    assert.deepEqual(limited.rejected.map(({ code, reason, stage }) => [code, reason, stage]), [
        ["jpeg-header-budget", "The JPEG header exceeds the 4,096-record inspection limit. Export a simpler PNG or JPEG and try again.", "inspection"]
    ]);
    const frames = [
        { width: 64, height: 48, channels: 3 }, { width: 65, height: 48, channels: 3 },
        { width: 64, height: 49, channels: 3 }, { width: 64, height: 48, channels: 1 }
    ];
    for (const [index, frame] of frames.entries()) {
        const { images } = await fixture([jpeg], { read, pictures: () => ({ kind: "still", count: 1, jpegYcbcr: true, frame, primaryEnd: 28 }) }).inspect();
        assert.equal(images[0].admission.image.pdfJpeg, index === 0 ? true : undefined);
        assert.equal(images[0].admission.image.primaryEnd, 28);
    }
});

test("a typed structure failure keeps its refusal kind despite an unfamiliar diagnostic", async () => {
    const failed = fixture([png], { read: (flag, args) => headers(args),
        pngPictures() { throw new OperationError("Unfamiliar structural detail.", { evidence: "damaged-source" }); } });
    const result = await failed.inspect();
    assert.equal(result.rejected[0].code, "damaged");
    assert.equal(result.rejected[0].diagnostic.message, "Unfamiliar structural detail.");
});

test("selection reports typed structure budgets with shared wording in both interfaces", async () => {
    const cases = [
        [jpeg, "jpeg-scan-budget", "The JPEG scan structure exceeds the 4,096-record inspection limit. Export a simpler PNG or JPEG and try again."],
        [jpeg, "jpeg-fill-budget", "A JPEG marker has more than 4,096 fill bytes. Export a simpler PNG or JPEG and try again."],
        [jpeg, "webp-chunk-budget", "The WebP structure exceeds the 4,096-chunk inspection limit. Export a simpler PNG or JPEG and try again."],
        [jpeg, "heif-box-budget", "The HEIF or AVIF structure exceeds the 4,096-box inspection limit. Export a simpler PNG or JPEG and try again."],
        [png, "png-chunk-budget", "The PNG structure exceeds the 131,072-chunk inspection limit. Export a simpler PNG or JPEG and try again."]
    ];
    for (const [file, code, wording] of cases) {
        const proof = () => ({ kind: "budget", code });
        const scan = fixture([file], { read: (flag, args) => headers(args), pictures: proof, pngPictures: proof });
        const selection = await scan.inspect();
        assert.deepEqual(selection.images, []);
        const [refusal] = selection.rejected;
        assert.deepEqual([refusal.code, refusal.stage, refusal.reason], [code, "inspection", wording]);
        assert.equal(renderDiagnostic(refusal), wording);
    }
});
