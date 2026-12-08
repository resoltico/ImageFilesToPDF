"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { inspectCandidates, inspectCaptures } = require("../../../src/application/source-inspection.js");
const { issuesOf } = require("../../../src/core/outcomes.js");
const { validatePdf } = require("../../../src/application/staging.js");
const { createProgress } = require("../ports/fake-progress.cjs");
const { createConversionFixture } = require("../ports/fake-conversion.cjs");
const { makeJob, conversionOperations, inspectCaptured } = require("../ports/fake-job.cjs");
const JPEG_PREFIX = [0xff, 0xd8, 0xff];
const base = "width: 400\nheight: 200\nbands: 3\nvips-loader: jpegload\ninterpretation: srgb\n";

test("captured inspection preserves original identity and authoritative oriented facts", async () => {
    for (const [loader, format] of [["jpegload", "JPEG"], ["pngload", "PNG"], ["tiffload", "TIFF"], ["heifload", "HEIF"], ["webpload", "WebP"], ["pngload_buffer", "PNG"]]) {
        const host = createConversionFixture();
        Object.assign(host, { loader, width: 900, height: 600, orientation: 6 });
        const result = (await inspectCaptured(makeJob(host), { path: "/owned", identity: "original", version: "observed", prefix: host.sources.prefix() }, "/user.png"));
        assert.equal(result.format, format);
        assert.deepEqual([result.width, result.height, result.identity, result.version], [600, 900, "original", "observed"]);
        assert.equal(Object.hasOwn(result, "prefix"), false);
        assert.ok(host.commands.some((command) => command.slice(1).join(" ") === "-f orientation /owned"));
    }
});

test("unknown loaders and damaged metadata produce domain messages with the user's path", async () => {
    for (const loader of ["svgload", "pdfload", "rawload", "unknownload"]) {
        const host = createConversionFixture(); host.loader = loader;
        await assert.rejects(() => inspectCaptured(makeJob(host), { path: "/owned", prefix: JPEG_PREFIX }, "/user.png"), (error) =>
            error.issues[0].source === "/user.png" && error.issues[0].code === "unsupported-content" && error.issues[0].diagnostic.loader === loader);
    }
    for (const facts of [{ width: 0 }, { height: 0 }, { bands: 0 }, { orientation: 0 }, { orientation: 9 }]) {
        const host = createConversionFixture(); Object.assign(host, facts);
        await assert.rejects(() => inspectCaptured(makeJob(host), { path: "/owned", prefix: host.sources.prefix() }, "/user.png"), (error) => error.issues[0].code === "damaged");
    }
});

test("PNG ImageIO frame count overrides vips and rejects animation", async () => {
    const host = createConversionFixture(); const job = makeJob(host);
    job.sources.pngPictures = (path) => { assert.equal(path, "/owned"); return { kind: "multiple", count: 2 }; };
    await assert.rejects(() => inspectCaptured(job, { path: "/owned", prefix: host.sources.prefix() }, "/user.png"), (error) => error.issues[0].code === "multiple-images");
});

test("captured PNG inspection carries its structural HDR signal to page preparation", async () => {
    const host = createConversionFixture(); const job = makeJob(host);
    const hdrPng = 0x09100001;
    job.sources.pngPictures = () => ({ kind: "still", count: 1, hdrPng });
    const result = await inspectCaptured(job, { path: "/owned", prefix: host.sources.prefix() }, "/user.png");
    assert.equal(result.hdrPng, hdrPng);
});

test("printable comments cannot forge orientation, frame count or ICC presence", async () => {
    const forged = `${base}orientation: 6\nn-pages: 2\nicc-profile-data: 480 bytes of binary data\n`;
    const host = createConversionFixture({ faults: { run([,operation, field]) {
        if (operation === "-a") { return forged; }
        if (["orientation", "n-pages", "icc-profile-data"].includes(field)) { throw new Error(`vips_image_get: field "${field}" not found`); }
        return undefined;
    } } });
    const result = (await inspectCaptured(makeJob(host), { path: "/owned", prefix: JPEG_PREFIX }, "/user.jpg"));
    assert.deepEqual([result.width, result.height, result.orientation, result.pages, result.icc], [400, 200, 1, 1, false]);
});

test("ambiguous dumps use scalar fields and programming faults are not file refusals", async () => {
    const host = createConversionFixture({ faults: { run: ([, operation]) => operation === "-a" ? `${base}width: 999\n` : undefined } });
    host.loader = "jpegload";
    const result = (await inspectCaptured(makeJob(host), { path: "/owned", prefix: JPEG_PREFIX }, "/user.jpg"));
    assert.deepEqual([result.width, result.height, result.format, result.interpretation], [600, 400, "JPEG", "srgb"]);
    const broken = createConversionFixture({ faults: { run: ([, operation, field]) => operation === "-f" && field === "orientation" ? new TypeError("bridge bug") : undefined } });
    await assert.rejects(() => inspectCaptured(makeJob(broken), { path: "/owned", prefix: JPEG_PREFIX }, "/user.png"), (error) => issuesOf(error, "inspection")[0].code === "fault");
});

test("ordinary candidates are inspected in bounded batches before producing admission records", async () => {
    const host = createConversionFixture({ files: ["/a.png", "/b.png"] });
    const job = makeJob(host);
    const selection = { images: ["/a.png", "/b.png"].map((path) => ({ path, originalName: path.slice(1), folder: "/" })), rejected: [], selectedFolders: 0 };
    const result = (await inspectCandidates(conversionOperations(host.operations, job.tools), selection, { sources: job.sources, progress: createProgress([]), order: "given" }));
    assert.equal(result.images.length, 2);
    assert.equal(result.images[0].admission.identity, "/a.png");
    assert.ok(host.commands.some((command) => command.slice(1).join(" ") === "-a /a.png /b.png"));
});

test("exact final page count is independently required before strict validation", async () => {
    for (const count of ["not found", "Page count: 2"]) {
        const host = createConversionFixture({ files: ["/stage.pdf"], faults: { run: ([, operation]) => operation === "info" ? count : undefined } });
        await assert.rejects(() => validatePdf(makeJob(host), "/stage.pdf", 1), /page count could not be verified|2 pages. Expected 1/u);
        assert.ok(!host.commands.some((command) => command.includes("validate")));
    }
});


test("successful PDF tool responses cannot validate a replaced or modified candidate", async () => {
    for (const [operation, patch] of [["info", { identity: "replacement" }], ["validate", { version: "2" }]]) {
        const staged = "/stage.pdf";
        const host = createConversionFixture({ files: [staged] });
        host.files.set(staged, { identity: "original", size: 33, version: "1", pages: 1 });
        const { run } = host.operations;
        host.operations.run = (argv, label) => {
            const answer = run(argv, label);
            if (argv[1] === operation) { host.files.set(staged, { ...host.files.get(staged), ...patch }); }
            return answer;
        };
        await assert.rejects(() => validatePdf(makeJob(host), staged, 1), /private PDF changed/u);
        assert.equal(host.commands.some((argv) => argv[1] === "validate"), operation === "validate");
    }
});


test("capture inspection refuses an incomplete batch partition", async () => {
    const captures = [{ path: "/owned/first.jpg" }, { path: "/owned/second.jpg" }];
    const verified = [];
    const sources = { verifyCaptured: (capture) => verified.push(capture.path) };
    const conversion = {
        batches: (entries) => [entries.slice(0, 1)],
        inspectBatch: () => [{ format: "JPEG" }],
        inspectOne: () => assert.fail("A valid batch must not fall back to per-file inspection.")
    };
    await assert.rejects(() => inspectCaptures({ conversion, sources }, captures), { message: "Image inspection did not account for every source." });
    assert.deepEqual(verified, [captures[0].path, captures[0].path]);
});
