"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { inspectCaptures } = require("../../../src/application/source-inspection.js");
const { beginPagePreparation } = require("../../../src/application/pages.js");
const { OperationError, UserCanceled } = require("../../../src/core/errors.js");
const { issuesOf } = require("../../../src/core/outcomes.js");
const { createConversionFixture } = require("../ports/fake-conversion.cjs");
const { makeJob, imageOf, preparePage } = require("../ports/fake-job.cjs");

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
    for (const patch of [{ width: 601 }, { orientation: 6 }, { loader: "jpegload" }]) {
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
    assert.ok(host.files.has(page.path));
    assert.deepEqual(calls.filter(([operation]) => ["avg", "thumbnail", "flatten"].includes(operation)), [
        ["avg", "checking image data"]
    ]);
});

test("pass-through carries the verified primary JPEG boundary into the page", async () => {
    const host = createConversionFixture({ files: ["/source.jpg"] });
    Object.assign(host, { loader: "jpegload", width: 64, height: 48 });
    host.sources.pictures = () => ({ kind: "still", count: 1, frame: { width: 64, height: 48, channels: 3 }, primaryEnd: 742 });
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
        await assert.rejects(() => work.verify({ capture: captured, facts }), (error) => error === mismatch);
    } finally { work.close(); }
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
        assert.throws(() => work.finish(verified), (error) => error === mismatch);
        assert.ok(!host.commands.some((argv) => argv[1] === "thumbnail"));
    } finally { work.close(); }
});
