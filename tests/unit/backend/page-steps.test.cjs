"use strict";

/*
 * Page preparation steps driven directly: the intermediate file exists only
 * for images with alpha, and the decode check runs only when asked for.
 */

const assert = require("node:assert/strict");
const test = require("node:test");
const { conversionOperations } = require("../../../src/backend/conversion.js");
const { OperationError, UserCanceled } = require("../../../src/core/errors.js");

function pageJob() {
    const removed = [];
    const ran = [];
    const traits = [];
    return {
        removed, ran, traits,
        tools: { vips: "/v/vips" },
        settings: { background: "#FFFFFF", quality: 85 },
        cleanupIssues: [],
        operations: {
            toolPath: (path) => path,
            run(argv, label, options) { ran.push(argv); traits.push(options); return Promise.resolve(""); },
            verifyFile: () => undefined,
            removeFile: (path) => { removed.push(path); return { state: "removed" }; }
        }
    };
}

const PAGE = { path: "/w/page-0.png", encoding: "png", placement: { widthPixels: 10, heightPixels: 10, relativeScale: 1 } };
const png = { format: "PNG", sampleFormat: "uchar" };
const depthOf = (interpretation) => interpretation.endsWith("16") ? "ushort" : "uchar";

test("unprofiled linear float TIFF explicitly converts to the sRGB transfer before tagging", async () => {
    const job = pageJob();
    const prepare = conversionOperations(job.operations, job.tools).prepareImage;
    const result = await prepare({ captured: { path: "/w/linear" }, page: PAGE, settings: job.settings, remove: job.operations.removeFile,
        source: { format: "TIFF", width: 10, height: 10, interpretation: "scrgb", sampleFormat: "float", bands: 3 } });
    assert.deepEqual(job.ran.map((argv) => argv[1]), ["autorot", "colourspace", "copy"]);
    assert.equal(job.ran[1].at(-1), "srgb");
    assert.deepEqual(result, { colorSpace: "srgb", colorOperation: "linear-rgb-to-srgb" });
});

test("a profiled linear TIFF uses the thumbnail's ICC transform without an explicit sRGB declaration", async () => {
    const job = pageJob();
    const prepare = conversionOperations(job.operations, job.tools).prepareImage;
    const result = await prepare({ captured: { path: "/w/linear" }, page: PAGE, settings: job.settings, remove: job.operations.removeFile,
        source: { format: "TIFF", width: 10, height: 10, interpretation: "scrgb", sampleFormat: "float", bands: 3, icc: true } });
    assert.deepEqual(result, {});
    assert.deepEqual(job.ran.map((argv) => argv[1]), ["thumbnail"]);
    assert.ok(job.ran[0].includes("--output-profile=srgb"));
});

test("fill selects upright pixels before either thumbnail or high-depth normalization and releases owned files", async () => {
    for (const depth of ["uchar", "ushort"]) {
        const job = pageJob();
        const prepare = conversionOperations(job.operations, job.tools).prepareImage;
        const crop = { left: 5, top: 0, width: 10, height: 10 };
        const page = { ...PAGE, placement: { ...PAGE.placement, crop } };
        const source = { ...png, width: 20, height: 10, bands: 3, interpretation: depth === "uchar" ? "srgb" : "rgb16", sampleFormat: depth };
        await prepare({ captured: { path: "/w/input" }, source, page, settings: job.settings, remove: job.operations.removeFile });
        const upright = depth === "uchar" ? "/w/page-0.png-upright.v" : "/w/page-0.png-autorot.v";
        const cropped = depth === "uchar" ? "/w/page-0.png-crop.v" : "/w/page-0.png-extract_area.v";
        assert.deepEqual(job.ran.map((argv) => argv[1]), ["autorot", "extract_area", depth === "uchar" ? "thumbnail" : "copy"]);
        assert.deepEqual(job.ran[0].slice(2), ["/w/input[fail-on=warning]", upright]);
        assert.deepEqual(job.ran[1].slice(2), [upright, cropped, "5", "0", "10", "10"]);
        assert.equal(job.ran[2][2], cropped);
        assert.deepEqual(job.removed.toSorted(), [upright, cropped].sort());
        assert.deepEqual(job.traits.map(({ env, timeoutMs }) => [env.VIPS_BLOCK_UNTRUSTED, timeoutMs]),
            [["1", 30250], [undefined, 30250], [undefined, 30250]]);
    }
});

function hdrPageJob() {
    const job = pageJob();
    job.tools.vipsheader = "/v/vipsheader";
    const { run } = job.operations;
    job.operations.run = async (argv, label, options) => {
        await run(argv, label, options);
        return argv[0] === job.tools.vipsheader ? job.readColor() : "";
    };
    job.readColor = () => "9\n16\n0\n1\n";
    const prepare = conversionOperations(job.operations, job.tools).prepareImage;
    job.prepare = (source) => prepare({ captured: { path: "/w/input" },
        source: { ...png, width: 10, height: 10, pngCicp: 0x09100001, sampleFormat: depthOf(source.interpretation), ...source },
        page: PAGE, settings: job.settings, remove: job.operations.removeFile });
    return job;
}

test("HDR PNG preparation checks native signaling and converts before the matte at the source depth", async () => {
    for (const [interpretation, bands, depth, background, prefix, suffix] of [
        ["grey16", 2, 16, "#FFFFFF", ["colourspace"], ["colourspace", "flatten"]],
        ["grey16", 2, 16, "#8E79E0", ["colourspace"], ["flatten"]],
        ["b-w", 1, 8, "#FFFFFF", [], ["colourspace"]],
        ["rgb16", 3, 16, "#FFFFFF", [], []]
    ]) {
        const job = hdrPageJob();
        job.settings.background = background;
        const result = await job.prepare({ interpretation, bands, icc: true });
        assert.deepEqual(result, suffix.includes("colourspace") ? {} : { colorSpace: "srgb" });
        const names = job.ran.map((argv) => argv[1]);
        assert.deepEqual(names, ["autorot", ...prefix, "-f", "CICP2scRGB", "scRGB2CICP", ...suffix, "copy"]);
        const rotated = "/w/page-0.png-autorot.v";
        const promoted = "/w/page-0.png-rgb16.v";
        const confirmed = prefix.length ? promoted : rotated;
        if (prefix.length) { assert.deepEqual(job.ran[1].slice(2), [rotated, promoted, "rgb16"]); }
        const [header] = job.ran.filter((argv) => argv[0] === job.tools.vipsheader);
        assert.deepEqual(header.slice(1), ["-f", "cicp-colour-primaries", "-f", "cicp-transfer-characteristics",
            "-f", "cicp-matrix-coefficients", "-f", "cicp-full-range-flag", confirmed]);
        const { readOnly, timeoutMs } = job.traits[names.indexOf("-f")];
        assert.deepEqual({ readOnly, timeoutMs }, { readOnly: undefined, timeoutMs: 30250 });
        assert.deepEqual(job.ran[names.indexOf("CICP2scRGB")].slice(2), [confirmed, "/w/page-0.png-CICP2scRGB.v"]);
        assert.deepEqual(job.ran[names.indexOf("scRGB2CICP")].slice(-3), [
            "--colour-primaries=bt709", "--transfer-characteristics=srgb", `--depth=${depth}`
        ]);
        if (suffix.includes("colourspace")) {
            const restore = job.ran[names.lastIndexOf("colourspace")];
            assert.deepEqual(restore.slice(2), ["/w/page-0.png-scRGB2CICP.v", "/w/page-0.png-colourspace.v", interpretation]);
        }
        if (background === "#8E79E0") {
            assert.deepEqual(job.ran[names.indexOf("flatten")].slice(2), ["/w/page-0.png-scRGB2CICP.v",
                "/w/page-0.png-flatten.v", "--background=36494 31097 57568", "--max-alpha=65535"]);
        }
        assert.equal(job.ran.at(-1).at(-1), `${PAGE.path}[keep=none,bitdepth=${depth}]`);
        assert.equal(new Set(job.removed).size, job.removed.length);
    }
});

test("an opaque non-HDR grayscale image with a profile keeps the ICC transform's RGB output", async () => {
    const job = hdrPageJob();
    assert.deepEqual(await job.prepare({ interpretation: "grey16", bands: 1, icc: true, pngCicp: undefined }), { colorSpace: "srgb" });
    assert.deepEqual(job.ran.map((argv) => argv[1]), ["autorot", "icc_transform", "copy"]);
    assert.equal(job.ran.at(-1)[2], "/w/page-0.png-icc_transform.v");
});

test("HDR PNG preparation fails visibly for unsupported or unconfirmed native color signaling", async () => {
    const source = { interpretation: "rgb16", bands: 3 };
    for (const pngCicp of [0x09100000, 0xff100001]) {
        const job = hdrPageJob();
        await assert.rejects(() => job.prepare({ ...source, pngCicp }), /color signaling that cannot be converted/u);
        assert.deepEqual(job.ran, []);
    }
    const missingColor = new OperationError('vipsheader: vips_image_get: field "cicp-transfer-characteristics" not found');
    const mismatchedColor = () => "9\n18\n0\n1\n";
    const unavailableColor = () => { throw missingColor; };
    for (const [readColor, cause] of [[mismatchedColor, undefined], [unavailableColor, missingColor]]) {
        const job = hdrPageJob();
        job.readColor = readColor;
        await assert.rejects(() => job.prepare(source), (error) => {
            assert.match(error.message, /decoder did not report this image’s HDR color signaling/u);
            assert.equal(error.cause, cause);
            return true;
        });
        assert.deepEqual(job.removed, ["/w/page-0.png-autorot.v"]);
    }
    for (const error of [new UserCanceled(), new OperationError("Unrelated native failure.")]) {
        const job = hdrPageJob();
        job.readColor = () => { throw error; };
        await assert.rejects(() => job.prepare(source), (caught) => caught === error);
    }
});

test("SDR cICP requires a matching decoder observation before converting or labeling the output", async () => {
    const source = { interpretation: "rgb16", bands: 3, pngCicp: 0x0c0d0001, icc: true };
    const job = hdrPageJob();
    job.readColor = () => "12\n13\n0\n1\n";
    assert.deepEqual(await job.prepare(source), { colorSpace: "srgb" });
    assert.deepEqual(job.ran.map((argv) => argv[1]), ["autorot", "-f", "CICP2scRGB", "scRGB2CICP", "copy"]);
    const unverified = hdrPageJob();
    await assert.rejects(() => unverified.prepare(source), /did not report this image’s cICP color signaling/u);
    assert.deepEqual(unverified.ran.map((argv) => argv[1]), ["autorot", "-f"]);
});

test("native preparation requires an admitted layout before launching a decoder", async () => {
    const job = hdrPageJob();
    await assert.rejects(() => job.prepare({ interpretation: "rgb16", bands: 5 }), /requires qualified source layout facts/u);
    assert.deepEqual(job.ran, []);
});

test("thumbnail output reports qualified sRGB as RGB or gray according to the source samples", async () => {
    for (const [interpretation, bands, observed, expected] of [
        ["srgb", 3, {}, {}],
        ["srgb", 3, { pngSrgb: true }, { colorSpace: "srgb" }],
        ["srgb", 3, { icc: true }, { colorSpace: "srgb" }],
        ["b-w", 1, { pngSrgb: true }, { colorSpace: "gray-srgb" }],
        ["b-w", 1, {}, {}]
    ]) {
        const job = pageJob();
        const result = await conversionOperations(job.operations, job.tools).prepareImage({ captured: { path: "/w/input" },
            source: { ...png, interpretation, bands, ...observed }, page: PAGE,
            settings: job.settings, remove: job.operations.removeFile });
        assert.deepEqual(result, expected);
        assert.deepEqual(job.ran.map((argv) => argv[1]), ["thumbnail"]);
        assert.equal(job.ran[0].includes("--output-profile=srgb"), bands === 3);
    }
});

test("gray-alpha output declares sRGB only when the input supplies sRGB signaling", async () => {
    for (const [interpretation, sampleFormat] of [["b-w", "uchar"], ["grey16", "ushort"]]) {
        for (const [background, pngSrgb, expected] of [
            ["#808080", true, { colorSpace: "gray-srgb" }],
            ["#4080C0", true, { colorSpace: "srgb" }],
            ["#808080", undefined, {}],
            ["#4080C0", undefined, {}]
        ]) {
            const job = pageJob();
            const prepare = conversionOperations(job.operations, job.tools).prepareImage;
            assert.deepEqual(await prepare({ captured: { path: "/w/input" }, page: PAGE, settings: { ...job.settings, background },
                remove: job.operations.removeFile,
                source: { format: "PNG", width: 10, height: 10, interpretation, sampleFormat, bands: 2, pngSrgb } }), expected);
        }
    }
});

test("only an image with alpha leaves an intermediate file to remove", async () => {
    const opaque = pageJob();
    await conversionOperations(opaque.operations, opaque.tools).prepareImage({ captured: { path: "/w/input-0" }, source: { ...png, bands: 3, interpretation: "srgb" },
        page: PAGE, settings: opaque.settings, remove: opaque.operations.removeFile });
    assert.deepEqual(opaque.removed, []);
    const alpha = pageJob();
    await conversionOperations(alpha.operations, alpha.tools).prepareImage({ captured: { path: "/w/input-0" }, source: { ...png, bands: 4, interpretation: "srgb" },
        page: PAGE, settings: alpha.settings, remove: alpha.operations.removeFile });
    assert.deepEqual(alpha.removed, ["/w/page-0.png.v"]);
    assert.deepEqual([...opaque.traits, ...alpha.traits].map(({ env, timeoutMs }) => [env.VIPS_BLOCK_UNTRUSTED, timeoutMs]), [
        ["1", 30000], ["1", 30000], [undefined, 30000]
    ]);
});

test("the decode operation checks the captured input", async () => {
    const checked = pageJob();
    await conversionOperations(checked.operations, checked.tools).checkDecode("/w/input-0");
    assert.equal(checked.ran.length, 1);
    assert.ok(checked.ran[0].some((arg) => arg.startsWith("/w/input-0")));
});

test("decoder refusal retains the native evidence and names the platform's installation guide", async () => {
    const job = pageJob();
    const message = "vips.exe: Support for this compression format has not been built in: HEVC";
    const diagnostic = { status: 1, message };
    const native = new OperationError("Decode failed.", { diagnostic });
    const run = (error) => {
        job.operations.platform = "win32";
        job.operations.run = () => { throw error; };
        return conversionOperations(job.operations, job.tools).checkDecode("/w/selected.heic");
    };
    await assert.rejects(() => run(native), (reported) => {
        const guide = "https://github.com/resoltico/ImageFilesToPDF#windows";
        const [issue] = reported.issues;
        assert.equal(reported.cause, native);
        assert.deepEqual(reported.diagnostic, diagnostic);
        assert.equal(reported.message, issue.message);
        assert.deepEqual(issue, { code: "decoder-missing", stage: "preparation",
            params: { codec: "HEVC", guide }, messageId: "sourceDecoderMissing", message: reported.message, diagnostic });
        assert.match(reported.message, /does not include the decoder for HEVC/u);
        return true;
    });
    const fault = new Error(message);
    await assert.rejects(() => run(fault), (reported) => reported === fault);
});

test("decode scales its budget with source pixels and uses the workspace settlement guard", async () => {
    const observed = [];
    const operations = {
        toolPath: (path) => path,
        run(argv, label, options) { observed.push([argv[1], options.readOnly, options.timeoutMs, options.env?.VIPS_BLOCK_UNTRUSTED]); return "Page count: 1"; },
        verifyFile: () => undefined
    };
    const conversion = conversionOperations(operations, { vips: "/v/vips" });
    await conversion.checkDecode("/w/input", { width: 1200, height: 1000 });
    await conversion.checkDecode("/w/input", { width: 1200 });
    await conversion.checkDecode("/w/input", { height: 1000 });
    assert.deepEqual(observed, [
        ["avg", undefined, 30500, "1"], ["avg", undefined, 30000, "1"], ["avg", undefined, 30000, "1"]
    ]);
});

test("16-bit preparation preserves native depth, scales the matte and releases intermediates as it advances", async () => {
    const source = { ...png, width: 20, height: 20, bands: 2, interpretation: "grey16", sampleFormat: "ushort", icc: false };
    const gray = pageJob();
    await conversionOperations(gray.operations, gray.tools).prepareImage({ captured: { path: "/w/input" },
        source, page: PAGE, settings: { ...gray.settings, background: "#8E79E0" }, remove: gray.operations.removeFile });
    assert.deepEqual(gray.ran, [
        ["/v/vips", "autorot", "/w/input[fail-on=warning]", "/w/page-0.png-autorot.v"],
        ["/v/vips", "colourspace", "/w/page-0.png-autorot.v", "/w/page-0.png-colourspace.v", "rgb16"],
        ["/v/vips", "flatten", "/w/page-0.png-colourspace.v", "/w/page-0.png-flatten.v",
            "--background=36494 31097 57568", "--max-alpha=65535"],
        ["/v/vips", "resize", "/w/page-0.png-flatten.v", "/w/page-0.png[keep=none,bitdepth=16]", "0.5", "--vscale=0.5"]
    ]);
    assert.deepEqual(gray.removed, ["/w/page-0.png-autorot.v", "/w/page-0.png-colourspace.v", "/w/page-0.png-flatten.v"]);
    assert.deepEqual(gray.traits.map(({ timeoutMs }) => timeoutMs), [30250, 30250, 30250, 30250]);

    const rgb = pageJob();
    const { run } = rgb.operations;
    const removalsAtStart = [];
    rgb.operations.run = (argv, label, options) => {
        removalsAtStart.push([...rgb.removed]);
        return run(argv, label, options);
    };
    await conversionOperations(rgb.operations, rgb.tools).prepareImage({ captured: { path: "/w/input" },
        source: { ...source, width: 10, height: 10, bands: 3, interpretation: "rgb16", icc: true },
        page: PAGE, settings: rgb.settings, remove: rgb.operations.removeFile });
    assert.deepEqual(rgb.ran.map((argv) => argv[1]), ["autorot", "icc_transform", "copy"]);
    assert.deepEqual(rgb.ran[1].slice(-3), ["srgb", "--embedded", "--depth=16"]);
    assert.equal(rgb.ran[2][2], "/w/page-0.png-icc_transform.v");
    assert.deepEqual(removalsAtStart, [[], [], ["/w/page-0.png-autorot.v"]]);
    assert.deepEqual(rgb.removed, ["/w/page-0.png-autorot.v", "/w/page-0.png-icc_transform.v"]);
});

test("16-bit opaque gray stays gray and only the axis requiring reduction is scaled", async () => {
    const job = pageJob();
    const env = [];
    const { run } = job.operations;
    job.operations.run = (argv, label, options) => { env.push(options.env); return run(argv, label, options); };
    const prepare = conversionOperations(job.operations, job.tools).prepareImage;
    for (const [width, height] of [[10, 20], [20, 10]]) {
        const captured = { path: "/w/input" };
        const source = { ...png, width, height, bands: 1, interpretation: "grey16", sampleFormat: "ushort", icc: false };
        await prepare({ captured, source, page: PAGE, settings: job.settings, remove: job.operations.removeFile });
    }
    assert.deepEqual(job.ran.map((argv) => argv[1]), ["autorot", "resize", "autorot", "resize"]);
    assert.deepEqual(job.ran.filter((argv) => argv[1] === "resize").map((argv) => argv.slice(-2)),
        [["1", "--vscale=0.5"], ["0.5", "--vscale=1"]]);
    assert.deepEqual(env, ["1", undefined, "1", undefined].map((block) => ({ VIPS_CONCURRENCY: "2", VIPS_DISC_THRESHOLD: "32m", VIPS_BLOCK_UNTRUSTED: block, ...(block ? { VIPS_UNLIMITED: undefined } : {}) })));
});

test("16-bit RGB alpha flattens without conversion through grayscale, and JPEG encoding stays in the JPEG path", async () => {
    const run = async (path, encoding) => {
        const job = pageJob();
        const prepare = conversionOperations(job.operations, job.tools).prepareImage;
        await prepare({ captured: { path: "/w/input" }, source: { ...png, width: 10, height: 10, bands: 4, interpretation: "rgb16", sampleFormat: "ushort" },
            page: { ...PAGE, path, encoding }, settings: job.settings, remove: job.operations.removeFile });
        return job.ran.map((argv) => argv[1]);
    };
    assert.deepEqual(await run("/w/rgb.png", "png"), ["autorot", "flatten", "copy"]);
    assert.deepEqual(await run("/w/rgb.jpg", "jpeg"), ["thumbnail"]);
});

test("a neutral matte keeps grayscale alpha images in their existing sample space", async () => {
    for (const [interpretation, operations, value] of [
        ["b-w", ["thumbnail", "flatten"], "--background=128"],
        ["grey16", ["autorot", "flatten", "copy"], "--background=32896"]
    ]) {
        const job = pageJob();
        await conversionOperations(job.operations, job.tools).prepareImage({ captured: { path: "/w/input" },
            source: { ...png, interpretation, sampleFormat: depthOf(interpretation), bands: 2, width: 10, height: 10 }, page: PAGE, settings: { ...job.settings, background: "#808080" },
            remove: job.operations.removeFile });
        assert.deepEqual(job.ran.map((argv) => argv[1]), operations);
        assert.ok(job.ran[1].includes(value));
        assert.ok(!job.ran[0].includes("--output-profile=srgb"));
    }
});

test("grayscale profile conversion retains the alpha band in the original sample space for a neutral matte", async () => {
    for (const [interpretation, operations] of [
        ["b-w", ["thumbnail", "colourspace", "flatten"]],
        ["grey16", ["autorot", "icc_transform", "colourspace", "flatten", "copy"]]
    ]) {
        const job = pageJob();
        await conversionOperations(job.operations, job.tools).prepareImage({ captured: { path: "/w/input" },
            source: { ...png, interpretation, sampleFormat: depthOf(interpretation), bands: 2, width: 10, height: 10, icc: true }, page: PAGE, settings: job.settings,
            remove: job.operations.removeFile });
        assert.deepEqual(job.ran.map((argv) => argv[1]), operations);
        const [, convert, flatten] = job.ran.slice(operations.indexOf("colourspace") - 1);
        assert.equal(convert.at(-1), interpretation);
        assert.equal(flatten[2], convert[3]);
        assert.ok(job.removed.includes(convert[3]));
        if (interpretation === "b-w") {
            assert.equal(convert[3], "/w/page-0.png-gray.v");
            assert.equal(job.traits[1].timeoutMs, 30250);
        }
    }
});

test("gray alpha must retain RGB for each non-neutral matte even when two components match", async () => {
    for (const background of ["#8080FF", "#FF8080"]) {
        const job = pageJob();
        await conversionOperations(job.operations, job.tools).prepareImage({ captured: { path: "/w/input" },
            source: { ...png, interpretation: "grey16", sampleFormat: "ushort", bands: 2, width: 10, height: 10 }, page: PAGE, settings: { ...job.settings, background },
            remove: job.operations.removeFile });
        assert.deepEqual(job.ran.map((argv) => argv[1]), ["autorot", "colourspace", "flatten", "copy"]);
        assert.equal(job.ran[1].at(-1), "rgb16");
    }
});

test("an RGB image with alpha keeps the color transform and all matte channels on white", async () => {
    const job = pageJob();
    await conversionOperations(job.operations, job.tools).prepareImage({ captured: { path: "/w/input" },
        source: { ...png, interpretation: "srgb", bands: 4, width: 10, height: 10 }, page: PAGE, settings: job.settings,
        remove: job.operations.removeFile });
    const [thumbnail, flatten] = job.ran;
    assert.ok(thumbnail.includes("--output-profile=srgb"));
    assert.ok(flatten.includes("--background=255 255 255"));
});
