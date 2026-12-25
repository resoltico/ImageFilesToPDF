"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { setImmediate } = require("node:timers/promises");
const { inspectCaptures } = require("../../../src/application/source-inspection.js");
const { beginPagePreparation } = require("../../../src/application/pages.js");
const { executeDocuments } = require("../../../src/application/documents.js");
const { OperationError, UserCanceled } = require("../../../src/core/errors.js");
const { issuesOf } = require("../../../src/core/outcomes.js");
const { createConversionFixture } = require("../ports/fake-conversion.cjs");
const { makeJob, imageOf, preparePage } = require("../ports/fake-job.cjs");

test("preparation evidence belongs to the selected captured page and its actual treatment", async () => {
    const { DEFAULT_SETTINGS } = require("../../../src/core/settings.js");
    const cases = [
        [{ format: "PNG", pngCicp: 0x09100001 }, { pngSignal: "hdr", colorOperation: "hdr-to-sdr-hard-clipping" }],
        [{ format: "PNG", pngCicp: 0x010d0001 }, { pngSignal: "sdr", colorOperation: "cicp-to-srgb" }],
        [{ format: "TIFF", interpretation: "scrgb", sampleFormat: "float" },
            { pngSignal: null, colorOperation: "linear-rgb-to-srgb" }],
        [{ format: "HEIF", icc: undefined, heifColor: { state: "absent", primary: 1, signals: [] } },
            { heifDecoder: null, iccReportedByDecoder: null, heifCodecSignal: "unexamined", pngSignal: null, colorOperation: null }],
        [{ format: "HEIF", heifDecoder: { "heif-primary": "1" } }, { heifDecoder: { "heif-primary": "1" } }],
        [{ format: "JPEG" }, { quality: 82, crop: { left: 100, top: 0, width: 400, height: 400 }, pngSignal: null }]
    ];
    for (const [facts, expected] of cases) {
        const image = imageOf("/source.png");
        Object.assign(image.admission.image, facts);
        const job = makeJob(createConversionFixture({ files: [image.path] }));
        job.settings = { ...DEFAULT_SETTINGS, orientation: "Auto" };
        if (facts.format === "JPEG") {
            Object.assign(job.settings, { paperSize: "Custom", customWidthMicrometres: 100000,
                customHeightMicrometres: 100000, fitMode: "fill-crop" });
        }
        job.conversion.prepareImage = () => facts.format === "TIFF" ? { colorOperation: "linear-rgb-to-srgb" } : {};
        const work = beginPagePreparation(job, image, 0);
        try {
            const capture = await work.ready;
            const verified = work.verify({ capture, facts: image.admission.image });
            const page = await work.finish(verified);
            for (const [key, value] of Object.entries(expected)) { assert.deepEqual(page.treatment[key], value); }
            assert.equal(page.treatment.embedding, "re-encoded");
            assert.equal(Object.hasOwn(page.treatment, "heifContainer"), facts.format === "HEIF");
            assert.equal(Object.hasOwn(page.treatment, "quality"), page.encoding === "jpeg");
            assert.ok(page.geometry.widthPoints >= page.geometry.heightPoints);
        } finally { work.close(); }
    }
});

test("normalization reads only the captured input and returns an image-sized page", async () => {
    const app = createConversionFixture({ files: ["/source.png"] });
    const job = makeJob(app);
    const page = (await preparePage(job, imageOf("/source.png"), 0));
    assert.equal(page.path, "/tmp/ImageFilesToPDF.X/0-page.png");
    assert.deepEqual([page.placement.widthPixels, page.placement.heightPixels], [595, 396]);
    const thumbnail = app.commands.find((command) => command.includes("thumbnail") && !command.some((argument) => argument.includes("nonexistent")));
    assert.ok(thumbnail.includes("/tmp/ImageFilesToPDF.X/input-0"));
    assert.ok(!app.commands.some((command) => command.includes("gravity") || command.includes("avg")));
    assert.ok(app.files.has("/source.png"));
    assert.ok(!app.files.has("/tmp/ImageFilesToPDF.X/input-0"));
});

test("programming faults during normalization retain fault meaning", async () => {
    const app = createConversionFixture({ files: ["/source.png"], faults: { run: ([, operation]) => operation === "thumbnail" ? new TypeError("adapter bug") : undefined } });
    await assert.rejects(() => preparePage(makeJob(app), imageOf("/source.png"), 0), (error) => issuesOf(error, "preparation")[0].code === "fault");
});

test("preparation preserves cancellation and software faults instead of wrapping them", async () => {
    const source = imageOf("/source.png");
    for (const failure of [new UserCanceled(), new TypeError("Raster adapter failed.")]) {
        const host = createConversionFixture({ files: [source.path] });
        const job = makeJob(host);
        job.conversion.prepareImage = () => { throw failure; };
        await assert.rejects(() => preparePage(job, source, 0), (error) => error === failure);
    }
});

test("captured facts that differ from admission refuse before rendering", async () => {
    for (const patch of [{ width: 601 }, { orientation: 6 }, { icc: true }]) {
        const app = createConversionFixture({ files: ["/source.png"] });
        Object.assign(app, patch);
        await assert.rejects(() => preparePage(makeJob(app), imageOf("/source.png"), 0), (error) => {
            assert.equal(error.issues[0].source, "/source.png");
            assert.match(error.issues[0].message, /changed after selection/u);
            return true;
        });
        assert.ok(!app.commands.some((command) => command.includes("thumbnail") || command.includes("avg")));
        assert.ok(!app.files.has("/tmp/ImageFilesToPDF.X/input-0"));
    }
});

test("missing admission is a contract fault and changed native identity is refused", async () => {
    const app = createConversionFixture({ files: ["/source.png"] });
    const source = imageOf("/source.png");
    await assert.rejects(() => preparePage(makeJob(app), { ...source, admission: undefined }, 0), /admission facts are required/u);
    const { capture } = app.sources;
    app.sources.capture = (from, to) => ({ ...capture(from, to), identity: "different" });
    await assert.rejects(() => preparePage(makeJob(app), source, 0), (error) => error.issues[0].code === "changed");
});

test("transparency uses an owned intermediate and reports each native operation", async () => {
    const host = createConversionFixture({ files: ["/source.png"], bands: 4 });
    const job = makeJob(host);
    const source = imageOf("/source.png");
    source.admission.image.bands = 4;
    const calls = [];
    const { run, verifyFile, removeFile } = job.operations;
    job.operations.run = (args, label) => { calls.push([args[1], label]); return run(args, label); };
    job.operations.verifyFile = (path, label) => { calls.push(["verify", path, label]); verifyFile(path, label); };
    job.operations.removeFile = (path) => { calls.push(["remove", path]); return removeFile(path); };
    const page = (await preparePage(job, source, 0));
    assert.deepEqual(calls.filter(([operation]) => ["thumbnail", "flatten", "verify", "remove"].includes(operation)), [
        ["thumbnail", "normalizing the image"], ["flatten", "flattening transparency"],
        ["verify", page.path, "prepared image"],
        ["remove", `${page.path}.v`], ["remove", `${job.workspace}/input-0`]
    ]);
    assert.ok(host.files.has(page.path));
    assert.ok(!host.files.has(`${page.path}.v`));
});

test("successful pass-through owns a verified private JPEG copy after full decoding", async () => {
    const host = createConversionFixture({ files: ["/source.jpg"] });
    Object.assign(host, { loader: "jpegload", width: 64, height: 48 });
    const job = makeJob(host);
    const source = imageOf("/source.jpg");
    Object.assign(source.admission.image, { loader: "jpegload", format: "JPEG", pdfJpeg: true, width: 64, height: 48 });
    const calls = [];
    const { run } = job.operations;
    job.operations.run = (args, label) => { calls.push([args[1], label]); return run(args, label); };
    const captures = [];
    const { capture } = host.sources;
    host.sources.capture = (...args) => { captures.push(args.slice(0, 2)); return capture(...args); };
    const page = await preparePage(job, source, 0);
    assert.deepEqual(captures, [[source.path, page.path]]);
    assert.equal(page.path, `${job.workspace}/input-0.jpg`);
    assert.equal(page.encoding, "jpeg");
    assert.equal(page.hasSourceMetadata, true);
    assert.deepEqual(page.treatment, {
        embedding: "unchanged-primary-jpeg", interpretation: "unspecified", colorOperation: null, format: "JPEG",
        decoderLayout: "srgb", decoderSampleFormat: "uchar", iccReportedByDecoder: false, pngSignal: null, jpegMetadata: undefined
    });
    assert.ok(host.files.has(page.path));
    assert.deepEqual(calls.filter(([operation]) => ["avg", "thumbnail", "flatten"].includes(operation)), [
        ["avg", "checking image data"]
    ]);
});

test("pass-through carries the verified primary JPEG boundary into the page", async () => {
    const host = createConversionFixture({ files: ["/source.jpg"] });
    Object.assign(host, { loader: "jpegload", width: 64, height: 48 });
    host.sources.pictures = () => ({ kind: "still", count: 1, jpegYcbcr: true, frame: { width: 64, height: 48, channels: 3 }, primaryEnd: 742 });
    const job = makeJob(host);
    const source = imageOf("/source.jpg");
    Object.assign(source.admission.image, { loader: "jpegload", format: "JPEG", pdfJpeg: true, width: 64, height: 48, primaryEnd: 742 });
    assert.equal((await preparePage(job, source, 0)).primaryEnd, 742);
});

test("decoder failure abandons the incomplete page and reports source and stage", async () => {
    const host = createConversionFixture({ files: ["/source.png"] });
    const job = makeJob(host);
    const { run } = job.operations;
    const draft = `${job.workspace}/0-page.png`;
    job.operations.run = (argv, label) => {
        if (argv[1] === "thumbnail") { host.files.set(draft, { identity: "partial", size: 1 }); throw new OperationError("Decoder refused data.", { command: "thumbnail", diagnostic: { message: "VipsPng: end of stream" } }); }
        return run(argv, label);
    };
    const source = imageOf("/source.png");
    await assert.rejects(() => preparePage(job, source, 0), (error) => {
        assert.equal(error.message, "/source.png: This image is damaged or incomplete. Export a fresh copy as PNG or JPEG and try again.");
        assert.deepEqual(error.issues, [{
            code: "damaged", stage: "preparation", params: {}, source: "/source.png", message: "This image is damaged or incomplete. Export a fresh copy as PNG or JPEG and try again.", messageId: "sourceDamaged",
            diagnostic: { message: "VipsPng: end of stream", command: "thumbnail" }
        }]);
        return true;
    });
    assert.ok(!host.files.has(draft));
    assert.ok(host.files.has(source.path));
});

test("a preparation refusal preserves other operation evidence and identifies the source", async () => {
    const source = imageOf("/source.png");
    const job = makeJob(createConversionFixture({ files: [source.path] }));
    const failure = new OperationError("The decoder exceeded its time limit.", {
        command: "thumbnail", diagnostic: { message: "Process timed out.", budget: "rendering" }, stack: "native runner",
        evidence: "native-timeout"
    });
    job.conversion.prepareImage = () => { throw failure; };
    await assert.rejects(() => preparePage(job, source, 0), (error) => {
        assert.equal(error.cause, failure);
        assert.equal(error.message, "/source.png: The decoder exceeded its time limit.");
        assert.deepEqual(error.issues, [{
            code: "native-timeout", stage: "preparation", params: {}, source: "/source.png",
            message: "The decoder exceeded its time limit.",
            diagnostic: { message: "Process timed out.", command: "thumbnail", budget: "rendering", stack: "native runner" }
        }]);
        return true;
    });
});

test("encoded output type and alpha determine whether a lossless intermediate is needed", async () => {
    const opaque = createConversionFixture({ files: ["/plain.png"] });
    const plain = await preparePage(makeJob(opaque), imageOf("/plain.png"), 0);
    assert.ok(plain.path.endsWith(".png"));
    assert.equal(plain.encoding, "png");
    assert.ok(!opaque.commands.some((command) => command.some((argument) => argument.includes("-page.png.v"))));
    const transparent = createConversionFixture({ files: ["/source.webp"], bands: 4 });
    transparent.loader = "webpload";
    const source = imageOf("/source.webp");
    Object.assign(source.admission.image, { format: "WebP", loader: "webpload", bands: 4 });
    const page = await preparePage(makeJob(transparent), source, 0);
    assert.ok(page.path.endsWith(".jpg"));
    assert.equal(page.encoding, "jpeg");
    assert.ok(!transparent.commands.some((command) => command.some((argument) => argument.includes("-page.jpg.v")) || command.includes("flatten")));
});

test("metadata policy can independently require re-encoding an otherwise eligible JPEG", async () => {
    const source = imageOf("/source.jpg");
    Object.assign(source.admission.image, { loader: "jpegload", format: "JPEG", pdfJpeg: true, width: 64, height: 48 });
    delete source.admission.image.icc;
    for (const imageMetadata of ["preserve", "strip"]) {
        const job = makeJob(createConversionFixture({ files: [source.path] }));
        job.settings.imageMetadata = imageMetadata;
        job.conversion.checkDecode = () => undefined;
        job.conversion.prepareImage = () => ({});
        const work = beginPagePreparation(job, source, 0);
        try {
            const capture = await work.ready;
            const page = await work.finish(work.verify({ capture, facts: source.admission.image }));
            assert.deepEqual([page.treatment.embedding, page.treatment.iccReportedByDecoder, page.hasSourceMetadata],
                [imageMetadata === "preserve" ? "unchanged-primary-jpeg" : "re-encoded", null,
                    imageMetadata === "preserve" ? true : undefined]);
        } finally { work.close(); }
    }
});

test("capture refusal names the original file and records the compared facts", async () => {
    const source = imageOf("/source.png");
    const host = createConversionFixture({ files: [source.path] });
    host.width = 601;
    await assert.rejects(() => preparePage(makeJob(host), source, 0), (error) => {
        assert.match(error.message, /^\/source\.png: The source changed after selection/u);
        const [issue] = error.issues;
        assert.equal(issue.diagnostic.admitted, source.admission);
        assert.equal(issue.diagnostic.captured.width, 601);
        return true;
    });
});


test("closing a captured source twice releases its owned file only once", async () => {
    const host = createConversionFixture({ files: ["/source.png"] });
    const job = makeJob(host);
    const work = beginPagePreparation(job, imageOf("/source.png"), 0);
    const captured = await work.ready;
    const removed = [];
    const { removeFile } = job.operations;
    job.operations.removeFile = (file) => { removed.push(file); return removeFile(file); };
    work.close();
    work.close();
    assert.deepEqual(removed, [captured.path]);
    assert.ok(host.files.has("/source.png"));
});


test("successful full decode does not establish that the JPEG capture stayed owned", async () => {
    const host = createConversionFixture({ files: ["/source.jpg"] });
    Object.assign(host, { loader: "jpegload", width: 64, height: 48 });
    const job = makeJob(host);
    const source = imageOf("/source.jpg");
    Object.assign(source.admission.image, { loader: "jpegload", format: "JPEG", pdfJpeg: true, width: 64, height: 48 });
    const work = beginPagePreparation(job, source, 0);
    try {
        const captured = await work.ready;
        const [facts] = await inspectCaptures(job, [captured]);
        const mismatch = new OperationError("Decoded capture ownership changed.");
        let changed = false;
        job.conversion.checkDecode = () => { changed = true; };
        job.sources.verifyCaptured = () => { if (changed) { throw mismatch; } };
        const verified = work.verify({ capture: captured, facts });
        assert.equal(changed, false);
        await assert.rejects(() => work.finish(verified), (error) => error === mismatch);
    } finally { work.close(); }
});

test("stopping after the JPEG decode prevents the private capture from being handed to the page queue", async () => {
    const host = createConversionFixture({ files: ["/source.jpg"] });
    Object.assign(host, { loader: "jpegload", width: 64, height: 48 });
    const job = makeJob(host);
    const source = imageOf("/source.jpg");
    Object.assign(source.admission.image, { loader: "jpegload", format: "JPEG", pdfJpeg: true, width: 64, height: 48 });
    const stopped = new UserCanceled();
    let decoded = false;
    job.conversion.checkDecode = () => { decoded = true; };
    job.operations.checkpoint = () => { if (decoded) { throw stopped; } };
    await assert.rejects(() => preparePage(job, source, 0), (error) => error === stopped);
    assert.ok(!host.files.has(`${job.workspace}/input-0.jpg`));
});

test("capture ownership can change between inspection and the ordered handoff", async () => {
    const host = createConversionFixture({ files: ["/source.png"] });
    const job = makeJob(host);
    const work = beginPagePreparation(job, imageOf("/source.png"), 0);
    try {
        const captured = await work.ready;
        const [facts] = await inspectCaptures(job, [captured]);
        const verified = await work.verify({ capture: captured, facts });
        const mismatch = new OperationError("Prepared capture ownership changed.");
        job.sources.verifyCaptured = () => { throw mismatch; };
        await assert.rejects(() => work.finish(verified), (error) => error === mismatch);
        assert.ok(!host.commands.some((argv) => argv[1] === "thumbnail"));
    } finally { work.close(); }
});

test("a four-JPEG wave overlaps captures and serializes full decodes; Stop waits for the active decode", async () => {
    for (const stop of [false, true]) {
        const images = Array.from({ length: 4 }, (unused, index) => imageOf(`/source-${index}.jpg`));
        for (const { admission } of images) {
            Object.assign(admission.image, { loader: "jpegload", format: "JPEG", pdfJpeg: true, width: 64, height: 48 });
        }
        const host = createConversionFixture({ files: images.map(({ path }) => path) });
        Object.assign(host, { loader: "jpegload", width: 64, height: 48 });
        const job = makeJob(host);
        const { capture } = job.sources;
        const { removeFile } = job.operations;
        const counts = { captures: 0, capturePeak: 0, decodes: 0, decodePeak: 0, started: 0, appended: 0 };
        job.sources.capture = async (...args) => {
            counts.captures += 1;
            counts.capturePeak = Math.max(counts.capturePeak, counts.captures);
            await setImmediate();
            counts.captures -= 1;
            return capture(...args);
        };
        job.conversion.checkDecode = async (file) => {
            counts.started += 1;
            counts.decodes += 1;
            counts.decodePeak = Math.max(counts.decodePeak, counts.decodes);
            await setImmediate();
            assert.ok(host.files.has(file));
            counts.decodes -= 1;
            if (stop) { throw new UserCanceled(); }
        };
        job.operations.removeFile = (file) => {
            if (file.includes("/input-")) { assert.equal(counts.decodes, 0); }
            return removeFile(file);
        };
        const noOp = () => undefined;
        const [record] = await executeDocuments({
            allocate: () => ({ path: `${job.workspace}/draft.pdf`, state: "building" }),
            parallelism: 4, capturing: noOp, beginning: noOp, prepared: noOp, completed: noOp, retain: noOp,
            capture: (image, index) => beginPagePreparation(job, image, index),
            inspect: (captures) => inspectCaptures(job, captures),
            verify: (work, facts) => work.verify(facts),
            prepare: (unused, index, work, facts) => work.finish(facts).finally(work.close),
            write: (unused, expected, produce) => produce({ append() { counts.appended += 1; } }),
            validate: () => ({}), publish: () => ({ state: "saved", issues: [] }),
            remove: job.operations.removeFile
        }, [{ sources: images, target: { path: "/out.pdf" } }]);
        assert.deepEqual([counts.capturePeak, counts.decodePeak, counts.started, counts.appended], [4, 1, stop ? 1 : 4, stop ? 0 : 4]);
        assert.equal(record.state, stop ? "canceled" : "saved");
        assert.ok(!host.commands.some((argv) => argv[1] === "thumbnail"));
        assert.ok(![...host.files.keys()].some((file) => file.includes("/input-")));
    }
});
