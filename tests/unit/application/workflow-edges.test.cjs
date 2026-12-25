"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { collectImageFiles } = require("../../../src/application/admission.js");
const { selectedItems } = require("../../../src/application/selection.js");
const { conversionOperations } = require("../ports/fake-job.cjs");
const { inspectCandidates } = require("../../../src/application/source-inspection.js");
const { publishPdf } = require("../../../src/application/publish.js");
const { keep } = require("../../../src/application/recovery.js");
const { unconfirmedClaim } = require("../../../src/application/publication-name.js");
const { createProgress } = require("../ports/fake-progress.cjs");
const { execute } = require("../../../src/application/workflow.js");
const { settings, fixture: conversionFixture, workflowOptions } = require("../ports/fake-workflow.cjs");
const { OperationError, UserCanceled } = require("../../../src/core/errors.js");
const { treeOf } = require("../ports/fake-tree.cjs");
const { createConversionFixture } = require("../ports/fake-conversion.cjs");
const { makeJob, imageOf, preparePage } = require("../ports/fake-job.cjs");

test("a drive root already supplies its directory separator and a trailing slash requires a directory", async () => {
    const tree = treeOf({ "C:/": ["p.png"] });
    tree.standardize = (value) => value === "C:/" ? value : value.replace(/\/+$/u, "");
    tree.entries = (value) => ({ names: value === "C:/" ? ["p.png"] : [], validate: () => null, inspect: (name) => tree.inspect(`C:/${name}`) });
    tree.inspect = (value) => ({ kind: value === "C:/" ? "directory" : "file", identity: value });
    const selection = (await collectImageFiles({ fileKind: () => "file" }, [{ path: "C:/" }, { path: "C:/readme/" }], tree));
    assert.deepEqual(selection.images.map((entry) => entry.folder), ["C:/"]);
    assert.equal(selection.rejected[0].code, "not-a-folder");
    assert.equal((await selectedItems(tree, [{ path: "C:/" }], { rejected: [] }))[0].kind, "directory");
});

test("natural selection prioritizes directories before paths, and given order retains explicit operands", async () => {
    const tree = treeOf({ "/z-folder": [] });
    const items = [{ path: "/c.png" }, { path: "/a.png" }, { path: "/z-folder" }];
    const paths = (roots) => roots.map(({ path }) => path);
    assert.deepEqual(paths(await selectedItems(tree, items, { rejected: [], order: "natural" })), ["/z-folder", "/a.png", "/c.png"]);
    assert.deepEqual(paths(await selectedItems(tree, items, { rejected: [], order: "given" })), ["/c.png", "/a.png", "/z-folder"]);
});

test("eligible JPEG passes through only after full decode; an unknown native failure stays operational", async () => {
    const host = createConversionFixture({ files: ["/source.jpg"] });
    Object.assign(host, { loader: "jpegload", width: 64, height: 48 });
    const source = imageOf("/source.jpg");
    Object.assign(source.admission.image, { loader: "jpegload", format: "JPEG", pdfJpeg: true, width: 64, height: 48, gainMap: false });
    const job = makeJob(host);
    assert.match((await preparePage(job, source, 0)).path, /input-0\.jpg$/u);
    assert.ok(host.commands.some((command) => command.includes("avg")));
    const { run } = job.operations;
    job.operations.run = (argv, label) => { if (argv.includes("avg")) { throw new OperationError("Unreadable scan."); } return run(argv, label); };
    await assert.rejects(() => preparePage(job, source, 1), (error) => error.issues[0].code === "operation" && error.issues[0].stage === "preparation" && error.issues[0].diagnostic.command === "");
});

test("strip disables byte-for-byte copying even for a JPEG otherwise eligible for pass-through", async () => {
    const host = createConversionFixture({ files: ["/source.jpg"] });
    Object.assign(host, { loader: "jpegload", width: 64, height: 48 });
    const source = imageOf("/source.jpg");
    Object.assign(source.admission.image, { loader: "jpegload", format: "JPEG", pdfJpeg: true, width: 64, height: 48, gainMap: false });
    const job = makeJob(host);
    job.settings.imageMetadata = "strip";
    await preparePage(job, source, 0);
    assert.ok(host.commands.some((argv) => argv.includes("thumbnail")), "strip must re-encode");
    assert.ok(!host.commands.some((argv) => argv.includes("avg")), "strip must skip the pass-through decode probe");
});

test("PNG count faults and damaged headers remain visible on the original source", async () => {
    const source = imageOf("/source.png");
    const host = createConversionFixture({ files: [source.path] });
    const { tools } = makeJob(host);
    const progress = createProgress([]);
    for (const error of [new OperationError("Cannot count"), new OperationError("Bad PNG", { issues: [{ code: "damaged", message: "Bad PNG", diagnostic: { detail: "test" } }] })]) {
        const sources = { ...host.sources, pngPictures() { throw error; } };
        const result = await inspectCandidates(conversionOperations(host.operations, tools),
            { images: [source], rejected: [] }, { sources, progress, order: "given" });
        assert.equal(result.rejected[0].code, error.message === "Bad PNG" ? "damaged" : "unexaminable");
        assert.equal(result.rejected[0].path, source.path);
    }
});

test("an ambiguous claim with no verified original yields no recovery path", () => {
    const original = { identity: "expected", size: 8 };
    const error = unconfirmedClaim({ facts: () => ({ identity: "foreign", size: 8 }) },
        { staged: "/private/file.pdf", original, path: "/public/file.pdf", claimed: original });
    assert.equal(error.recovery, null);
    assert.equal(error.issues[0].code, "fault");
});

function publicationFixture() {
    const staged = "/work/ready.pdf";
    const host = createConversionFixture({ files: [staged] });
    const job = makeJob(host);
    job.artifacts.set(staged, { path: staged, state: "validated", verified: { ...job.publication.facts(staged) } });
    return { host, job, staged, target: "/public/out.pdf" };
}

test("measurement errors after a claim preserve the confirmed private path", async () => {
    const { host, job, staged, target } = publicationFixture();
    const { facts } = host.publication;
    host.publication.facts = (file) => {
        if (file === target) { throw new Error("Lost acknowledgement"); }
        return facts(file);
    };
    await assert.rejects(() => publishPdf(job, staged, target), (error) => error.recovery === staged && error.issues[0].diagnostic.detail.message === "Lost acknowledgement");
    assert.ok(host.files.has(staged));
    assert.ok(host.files.has(target));
});

test("recovery checks destination sizes and retains the private original on ambiguous acknowledgement", async () => {
    const { host, job, staged, target } = publicationFixture();
    const { facts, link } = host.publication;
    host.publication.link = (from, to) => to === target ? { state: "denied", diagnostic: { message: "Permission denied." } } : link(from, to);
    host.publication.facts = (file) => file.startsWith("/Downloads/") ? { ...facts(file), size: 7 } : facts(file);
    await assert.rejects(() => publishPdf(job, staged, target), (error) => error.recovery === staged);
    assert.ok(host.files.has(staged));
    assert.ok(host.files.has("/Downloads/out.pdf"));
    await assert.rejects(() => keep(job, { staged }, {}), /intent is required/u);
});

test("ambiguous batched vips headers are confirmed individually", async () => {
    const files = ["/first.png", "/second.png"];
    const host = createConversionFixture({ files });
    const { operations } = host;
    const { run } = operations;
    operations.run = (argv, label) => {
        if (argv[1] === "-a" && argv.length > 3) { throw new OperationError("Ambiguous combined response."); }
        return run(argv, label);
    };
    const { tools } = makeJob(host);
    const result = (await inspectCandidates(conversionOperations(operations, tools), { images: files.map(imageOf), rejected: [] },
        { sources: host.sources, progress: createProgress([]), order: "given" }));
    assert.deepEqual(result.images.map((image) => image.path), files);
    assert.equal(host.commands.filter((command) => command.includes("-a")).length, 2);
});

test("cross-device Downloads recovery reports its native cause and any cleanup failure", async () => {
    const { host, job, staged, target } = publicationFixture();
    const { link } = host.publication;
    host.publication.link = (from, to) => {
        if (to === target) { return { state: "denied", diagnostic: { message: "Permission denied." } }; }
        return from === staged ? { state: "cross-device" } : link(from, to);
    };
    job.operations.removeFile = () => ({ state: "failed", issue: { code: "cleanup", stage: "cleanup", message: "Could not remove the original." } });
    await assert.rejects(() => publishPdf(job, staged, target), (error) => {
        assert.equal(error.recovery, "/Downloads/out.pdf");
        assert.equal(error.issues[0].diagnostic.message, "Permission denied.");
        assert.ok(error.issues.some((issue) => issue.code === "cleanup"));
        return true;
    });
    assert.ok(host.files.has(staged));
    assert.ok(host.files.has("/Downloads/out.pdf"));
});

test("a blank native destination detail falls back to the operation error", async () => {
    const { host, job, staged, target } = publicationFixture();
    const { link } = host.publication;
    host.publication.link = (from, to) => to === target ? { state: "denied", diagnostic: { message: " " } } : link(from, to);
    await assert.rejects(() => publishPdf(job, staged, target), (error) =>
        error.issues[0].diagnostic.message === "The PDF could not be saved to its requested destination.");
});

test("missing an individual native operation fails before reclamation or selection", async () => {
    const host = createConversionFixture();
    const { storage, publication, sources, destinationNames } = host;
    const tree = treeOf({});
    const invocation = { inputItems: ["/source.png"] };
    const progress = createProgress([]);
    const capabilities = { tree, storage, publication, sources, destinationNames };
    const interaction = { kind: "unattended" };
    const { tools } = makeJob(host);
    let reclaimed = false;
    const run = (ports) => execute(invocation, { interaction, progress, now: () => new Date(), close: () => undefined, capabilities: () => ports, operations: host.operations, conversion: () => conversionOperations(host.operations, tools), reclaim() { reclaimed = true; return []; } });
    for (const field of ["facts", "readable", "capture", "prefix", "pngPictures", "pictures"]) {
        const incomplete = { ...capabilities, sources: { ...sources, [field]: undefined } };
        assert.match((await run(incomplete)).issues[0].message, /Required filesystem\/source capabilities/u);
    }
    assert.match((await run({ ...capabilities, destinationNames: {} })).issues[0].message,
        /Required filesystem\/source capabilities/u);
    assert.equal(reclaimed, false);
});

test("a mixed resource cleanup error keeps cancellation and takes an independent diagnostic snapshot", () => {
    const { requireReleasedResources } = require("../../../src/application/owned-cleanup.js");
    const cleanup = { code: "cleanup", stage: "cleanup", message: "A temporary file could not be removed." };
    const canceled = { code: "canceled", stage: "cleanup", message: "User canceled." };
    const job = { cleanupIssues: [cleanup, canceled] };
    assert.throws(() => requireReleasedResources(job), (error) => {
        assert.ok(error instanceof UserCanceled);
        assert.deepEqual(error.issues, [cleanup, canceled]);
        assert.notEqual(error.issues, job.cleanupIssues);
        return true;
    });
    job.cleanupIssues.pop();
    assert.throws(() => requireReleasedResources(job), (error) => {
        assert.equal(error.message, "Owned temporary work could not be released; conversion stopped to preserve the resource bound.");
        assert.deepEqual(error.issues, [cleanup]);
        assert.notEqual(error.issues, job.cleanupIssues);
        return true;
    });
});

test("a selected package may carry a trailing slash", async () => {
    const tree = treeOf({ "/p/Book.photoslibrary": [] });
    tree.standardize = (value) => value.replace(/\/+$/u, "");
    tree.inspect = (value) => ({ kind: "package", identity: value });
    const roots = await selectedItems(tree, [{ path: "/p/Book.photoslibrary/" }], []);
    assert.equal(roots[0].kind, "package");
});

test("an early plan fault retains observed omissions without claiming a plan", async () => {
    const { app, caps } = conversionFixture({ files: ["/album/ok.png"] });
    const sample = treeOf({ "/album": [".hidden.png", "ok.png", "z-unexamined.png"] });
    const tree = { ...sample, inspect(path) {
        if (path === "/album/z-unexamined.png") { throw new UserCanceled(); }
        return sample.inspect(path);
    } };
    const result = await execute({ operation: "plan", settings, inputItems: ["/album"], recursive: true },
        workflowOptions(app, { capabilities: { ...caps, tree }, interaction: { kind: "unattended" } }));
    assert.equal(result.state, "canceled");
    assert.equal(result.plan, undefined);
    assert.equal(result.settings, null);
    assert.deepEqual(result.duplicates, []);
    assert.deepEqual(result.skipped, [{ path: "/album/.hidden.png", code: "hidden" }]);
    assert.deepEqual(result.rejected, []);
});

test("an invalidated branch withholds its images while strict and partial rules still apply", async () => {
    const parent = "/album/parent";
    const nested = "/album/parent/nested";
    const source = "/album/safe.png";
    for (const [kind, allowPartial, expectedState] of [
        ["hidden", false, "complete"], ["changed", false, "incomplete"], ["changed", true, "incomplete"]
    ]) {
        const { app, caps } = conversionFixture({ files: ["/album/parent/early.png", "/album/parent/nested/late.png", source] });
        const sample = treeOf({ "/album": ["parent", "safe.png"], [parent]: ["early.png", "nested"], [nested]: ["late.png"] });
        const tree = { ...sample, entries(path) {
            const listing = sample.entries(path);
            if (path !== nested) { return listing; }
            let checks = 0;
            return { ...listing, validate: () => { checks += 1; return checks === 2 ? { kind, path: parent } : null; } };
        } };
        const result = await execute({ settings, inputItems: ["/album"], recursive: true, allowPartial },
            workflowOptions(app, { capabilities: { ...caps, tree }, interaction: { kind: "unattended" } }));
        assert.equal(result.state, expectedState);
        assert.deepEqual(result.rejected.map(({ code }) => code), kind === "changed" ? ["folder-changed"] : []);
        assert.deepEqual(result.skipped, kind === "hidden" ? [{ code: "hidden", path: parent }] : []);
        assert.deepEqual(result.documents.flatMap(({ sources }) => sources), kind === "hidden" || allowPartial ? [source] : []);
        assert.equal(result.reviewed, kind !== "hidden" && allowPartial ? true : undefined);
    }
});

test("planning reports raster limiting and rejects oversized actual size before writing", async () => {
    const { app, caps } = conversionFixture();
    Object.assign(app, { width: 16000, height: 16000 });
    const invocation = { inputItems: ["/source.png"], timestamp: "20261029_010203", settings: {
        ...settings, paperSize: "A3", resolutionLimit: 1017
    } };
    const options = { interaction: { kind: "unattended" }, capabilities: caps };
    const planned = await execute({ ...invocation, operation: "plan" }, workflowOptions(app, options));
    assert.equal(planned.plan.rasterBudgetLimitedPages, 1);
    const oversized = await execute({ ...invocation, operation: "convert", settings: {
        ...invocation.settings, fitMode: "actual-size", physicalPpi: 72
    } }, workflowOptions(app, options));
    assert.equal(oversized.issues[0].code, "actual-size-oversized");
    assert.equal(oversized.issues[0].source, "/source.png");
    assert.deepEqual(oversized.documents, []);
});
