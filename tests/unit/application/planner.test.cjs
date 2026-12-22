"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { planDocuments, requirePlanParent } = require("../../../src/application/planner.js");
const { PathRefusal, PATH_PROBLEM } = require("../../../src/core/path-refusal.js");
const { DEFAULT_SETTINGS } = require("../../../src/core/settings.js");
const { OperationError } = require("../../../src/core/errors.js");

const images = [
    { originalName: "photo.jpg", path: "/a/photo.jpg", folder: "/a/" },
    { originalName: "photo.jpg", path: "/b/photo.jpg", folder: "/b/" }
];
const settings = { ...DEFAULT_SETTINGS, mode: "separate" };
const timestamp = "20261130_112233";

test("an advisory exact directory plan reports shared candidate paths without allocating them", async () => {
    const ports = { outputName: () => "photo.pdf", destinationNames: { inspectParent: () => "verified",
        occupant: (path) => path === "/out/photo.pdf" ? { directory: false } : null } };
    const plan = await planDocuments(settings, { images }, { destination: { kind: "directory", path: "/out" }, timestamp, advisory: true }, ports);
    assert.deepEqual(plan.documents.map(({ target }) => target.path), ["/out/photo.pdf", "/out/photo.pdf"]);
    assert.deepEqual(plan.issues, []);
    assert.deepEqual(plan.targets, [
        { kind: "exact-directory", path: "/out/photo.pdf", occupancy: "occupied" },
        { kind: "exact-directory", path: "/out/photo.pdf", occupancy: "occupied" }
    ]);
    const automatic = await planDocuments(settings, { images }, { destination: { kind: "beside-sources" }, timestamp, advisory: true }, ports);
    assert.deepEqual(automatic.documents.map(({ target }) => target.path), ["/a/photo.pdf", "/b/photo.pdf"]);
    assert.deepEqual(automatic.targets, [
        { kind: "automatic", path: "/a/photo.pdf", occupancy: "available" },
        { kind: "automatic", path: "/b/photo.pdf", occupancy: "available" }
    ]);
});

test("an unavailable or replaced explicit parent aborts before the planner hands execution a target", async () => {
    const destination = { kind: "file", path: "/out/photo.pdf" };
    const left = () => { throw new PathRefusal(PATH_PROBLEM.missing); };
    const plan = (directoryIdentity) => planDocuments(DEFAULT_SETTINGS, { images },
        { destination, timestamp, advisory: false }, { destinationNames: { inspectParent: directoryIdentity, occupant: () => null } });
    await assert.rejects(() => plan(left), /destination folder does not exist/u);
    let parent = 0;
    await assert.rejects(() => plan(() => String(parent += 1)), ({ issues: [issue] }) => {
        assert.equal(issue.code, "destination-changed");
        assert.equal(issue.stage, "planning");
        assert.deepEqual(issue.params, { path: "/out/" });
        assert.match(issue.message, /destination directory changed after planning: \/out\//u);
        return true;
    });
});

test("read-only estimates leave every image stem unchanged", async () => {
    const { outputNameForSeparate } = require("../../../src/core/naming.js");
    const records = ["photo.jpg", "photo.png", "photo-jpg 2.png", "photo-jpg.png"].map((originalName) => ({ originalName, folder: "/source/" }));
    const plan = await planDocuments(settings, { images: records },
        { destination: { kind: "directory", path: "/out" }, timestamp, advisory: true },
        { outputName: outputNameForSeparate, destinationNames: { inspectParent: () => "verified", occupant: () => null } });
    assert.deepEqual(plan.documents.map(({ target }) => target.path), ["/out/photo.pdf", "/out/photo.pdf", "/out/photo-jpg 2.pdf", "/out/photo-jpg.pdf"]);
});

test("permission and read-only errors refuse explicit destinations before probing targets", async () => {
    const candidates = [
        { kind: "file", path: "/out/file.pdf" },
        { kind: "directory", path: "/out/" }
    ];
    for (const destination of candidates) {
        const mode = destination.kind === "file" ? "combined" : "separate";
        const refusals = [
            [PATH_PROBLEM.unreadable, "destination-unreadable", "planning", /could not be read/u],
            [PATH_PROBLEM.readOnly, "destination-read-only", "planning", /read-only volume/u],
            [PATH_PROBLEM.missing, "destination-missing", "request", /does not exist/u]
        ];
        for (const [code, outcome, stage, wording] of refusals) {
            const nativeError = new PathRefusal(code);
            const names = {
                inspectParent(directory) { assert.equal(directory, "/out/"); throw nativeError; },
                occupant() { assert.fail("a denied directory cannot be probed"); }
            };
            const intent = { destination, timestamp, advisory: true };
            await assert.rejects(() => planDocuments({ ...DEFAULT_SETTINGS, mode }, { images }, intent, { destinationNames: names }),
                (error) => {
                    const [issue] = error.issues;
                    assert.equal(error.cause, nativeError);
                    assert.equal(issue.stage, stage);
                    assert.deepEqual(issue.params, { path: "/out" });
                    assert.equal(issue.code, outcome);
                    assert.match(issue.message, wording);
                    return true;
                });
        }
    }
});

test("a typed write refusal keeps every component of the destination folder", async () => {
    const destination = { kind: "directory", path: "/parent/out" };
    const cause = new PathRefusal(PATH_PROBLEM.notWritable);
    const destinationNames = { inspectParent() { throw cause; } };
    await assert.rejects(() => planDocuments(DEFAULT_SETTINGS, { images }, { destination, advisory: true }, { destinationNames }), (error) =>
        error.cause === cause && error.issues[0].code === "destination-denied" && error.issues[0].params.path === "/parent/out");
});

test("a named non-folder is an invalid request and unreadable targets are planning issues", async () => {
    const destination = { kind: "file", path: "/out/result.pdf" };
    for (const [code, outcome, stage] of [[PATH_PROBLEM.notDirectory, "destination-not-folder", "request"], [PATH_PROBLEM.unexaminable, "destination-unavailable", "planning"],
        [PATH_PROBLEM.inUse, "destination-in-use", "planning"]]) {
        const cause = new PathRefusal(code);
        const destinationNames = { inspectParent() { throw cause; } };
        await assert.rejects(() => planDocuments(DEFAULT_SETTINGS, { images }, { destination, advisory: true }, { destinationNames }),
            (error) => error.cause === cause && error.issues[0].code === outcome && error.issues[0].stage === stage);
    }
});

test("an occupied exact file reports the unchanged target without rechecking the parent for a preview", async () => {
    const output = "/out/result.pdf";
    const destination = { kind: "file", path: output };
    let inspections = 0;
    const destinationNames = { inspectParent() { inspections += 1; return "parent"; }, occupant: (path) => path === output ? { directory: false } : null };
    const plan = await planDocuments(DEFAULT_SETTINGS, { images }, { destination, advisory: true }, { destinationNames });
    assert.equal(inspections, 1);
    assert.deepEqual(plan.targets, [{ kind: "exact-file", path: output, occupancy: "occupied" }]);
    assert.deepEqual(plan.documents.map(({ exactParent, exactFile }) => [exactParent, exactFile]), [["parent", true]]);
    assert.deepEqual(plan.issues.map(({ code, stage, params }) => [code, stage, params]),
        [["output-exists", "publication", { path: output }]]);
});

test("an unexpected adapter failure is propagated instead of being called a destination refusal", async () => {
    const destination = { kind: "file", path: "/out/exact.pdf" };
    const fault = new TypeError("Broken destination adapter");
    const options = { destinationNames: { inspectParent() { throw fault; } } };
    await assert.rejects(() => planDocuments(DEFAULT_SETTINGS, { images }, { destination, timestamp, advisory: true }, options),
        (error) => error === fault);
    // eslint-disable-next-line no-throw-literal -- A host adapter can throw a non-error value.
    const opaque = { destinationNames: { inspectParent() { throw null; } } };
    await assert.rejects(() => planDocuments(DEFAULT_SETTINGS, { images }, { destination, timestamp, advisory: true }, opaque),
        (error) => error === null);
});

test("execution fixes the selected parent and leaves both generated names for publication", async () => {
    const visits = [];
    const names = { inspectParent(directory) { visits.push(directory); return "folder id"; },
        occupant: () => assert.fail("Generated names are checked by the claim.") };
    const plan = await planDocuments(settings, { images }, { destination: { kind: "directory", path: "/out" }, timestamp, advisory: false },
        { destinationNames: names, outputName: () => "photo.pdf" });
    assert.deepEqual(visits, ["/out/", "/out/"]);
    assert.deepEqual(plan.documents.map(({ target, exactParent, exactFile }) => [target.path, exactParent, exactFile]),
        [["/out/photo.pdf", "folder id", false], ["/out/photo.pdf", "folder id", false]]);
    assert.deepEqual(plan.issues, []);
});

test("advisory candidates use the selected placement", async () => {
    const { outputNameForSeparate } = require("../../../src/core/naming.js");
    const records = [
        { originalName: "photo.jpg", path: "/a/photo.jpg", folder: "/a/" },
        { originalName: "photo.png", path: "/b/photo.png", folder: "/b/" },
        { originalName: "other.jpg", path: "/a/other.jpg", folder: "/a/" },
        { originalName: "other.png", path: "/a/other.png", folder: "/a/" }
    ];
    const checked = [];
    const ports = { outputName: outputNameForSeparate, destinationNames: {
        inspectParent(directory) { checked.push(directory); return "folder"; }, occupant: () => null
    } };
    const automatic = await planDocuments(settings, { images: records }, {
        destination: { kind: "beside-sources" }, timestamp, advisory: true
    }, ports);
    assert.deepEqual(automatic.documents.map(({ target }) => target.path),
        ["/a/photo.pdf", "/b/photo.pdf", "/a/other.pdf", "/a/other.pdf"]);
    const exact = await planDocuments(settings, { images: records }, {
        destination: { kind: "directory", path: "/out///" }, timestamp, advisory: true
    }, ports);
    assert.deepEqual(exact.documents.map(({ target }) => target.path),
        ["/out/photo.pdf", "/out/photo.pdf", "/out/other.pdf", "/out/other.pdf"]);
    assert.deepEqual(checked, ["/a/", "/b/", "/out/"]);
});

test("case and Unicode spellings remain unchanged at planning", async () => {
    const records = ["Café.png", "CAFE\u0301.png"].map((originalName) => ({ originalName, folder: "/a/" }));
    const destination = { kind: "directory", path: "/out" };
    const outputName = ({ originalName }) => originalName.replace(/\.png$/u, ".pdf");
    const occupant = (path) => path === "/out/CAFE\u0301.pdf" ? { directory: false } : null;
    const destinationNames = { inspectParent: () => "directory", occupant, groups: () => [0, 0],
        distinct: (folder, id, targets) => [targets[0], `${folder}CAFE\u0301 2.pdf`] };
    const plan = (advisory) => planDocuments(settings, { images: records }, { destination, timestamp, advisory }, { destinationNames, outputName });
    assert.deepEqual((await plan(true)).targets.filter(({ occupancy }) => occupancy === "occupied").map(({ path }) => path), ["/out/CAFE\u0301.pdf"]);
    assert.deepEqual((await plan(false)).issues, []);
    assert.deepEqual((await plan(false)).documents.map((document) => document.target.path), ["/out/Café.pdf", "/out/CAFE\u0301.pdf"]);
    destinationNames.occupied = () => true;
    assert.deepEqual((await plan(false)).issues, [], "the exclusive claim checks generated names");
});

test("advisory observation errors are distinguished from occupation and unexpected failures", async () => {
    const destination = { kind: "directory", path: "/out" };
    let failure = new Error("Metadata is inaccessible");
    const names = { inspectParent: () => "folder", occupant: () => undefined };
    const plan = () => planDocuments(settings, { images }, { destination, timestamp, advisory: true },
        { outputName: () => "photo.pdf", destinationNames: names });
    const observed = await plan();
    assert.deepEqual(observed.issues, []);
    assert.deepEqual(observed.targets.map(({ occupancy }) => occupancy), ["unknown", "unknown"]);
    names.occupant = () => { throw failure; };
    await assert.rejects(plan, (error) => error === failure);
    failure = null;
    await assert.rejects(plan, (error) => error === null);
});

test("a single generated name reports occupation as advice", async () => {
    const visited = [];
    const plan = await planDocuments(settings, { images: images.slice(0, 1) },
        { destination: { kind: "directory", path: "/out" }, timestamp, advisory: true },
        { outputName: () => "photo.pdf", destinationNames: {
            inspectParent: () => "folder",
            occupant(file) { visited.push(file); return { directory: false }; }
        } });
    assert.deepEqual(visited, ["/out/photo.pdf"]);
    assert.deepEqual(plan.issues, []);
    assert.equal(plan.targets[0].occupancy, "occupied");
});

test("a destination inspection refusal stays a planning issue even without a native error code", async () => {
    const cause = new OperationError("Unverified directory");
    const intent = { destination: { kind: "file", path: "/out/result.pdf" }, timestamp, advisory: true };
    const ports = { destinationNames: { inspectParent() { throw cause; } } };
    await assert.rejects(() => planDocuments(DEFAULT_SETTINGS, { images }, intent, ports), (error) => {
        assert.equal(error.cause, cause);
        assert.deepEqual(error.issues.map(({ code, stage }) => [code, stage]), [["destination-unavailable", "planning"]]);
        return true;
    });
});


test("automatic plans check the target folder and report occupation without an exact-target refusal", async () => {
    const destination = { kind: "beside-sources" };
    const probes = [];
    const destinationNames = {
        inspectParent(path) { probes.push(path); return "folder"; },
        occupant(path) { probes.push(path); return { directory: false }; }
    };
    const ports = { outputName: () => "photo.pdf", destinationNames };
    const plan = (advisory) => planDocuments(settings, { images: images.slice(0, 1) }, { destination, timestamp, advisory }, ports);
    await requirePlanParent(destinationNames, destination, null);
    const preview = await plan(true);
    assert.deepEqual(preview.targets, [{ kind: "automatic", path: "/a/photo.pdf", occupancy: "occupied" }]);
    assert.deepEqual(preview.issues, []);
    const execution = await plan(false);
    assert.deepEqual(execution.issues, []);
    assert.deepEqual(probes, ["/a/", "/a/photo.pdf"]);
});

test("an automatic plan refuses a read-only target folder before looking up output names", async () => {
    const refusal = new PathRefusal(PATH_PROBLEM.readOnly);
    const destinationNames = {
        inspectParent() { throw refusal; },
        occupant() { assert.fail("A read-only target cannot be probed."); }
    };
    await assert.rejects(() => planDocuments(settings, { images }, {
        destination: { kind: "beside-sources" }, timestamp, advisory: true
    }, { destinationNames, outputName: () => "photo.pdf" }), (error) => {
        assert.equal(error.issues[0].code, "destination-read-only");
        assert.match(error.message, /read-only volume/u);
        assert.equal(error.cause, refusal);
        return true;
    });
});

test("an appeared folder is distinguished from another entry at an exact PDF path", async () => {
    const destination = { kind: "file", path: "/out/report.pdf" };
    const exact = { ...DEFAULT_SETTINGS, mode: "combined" };
    for (const [occupant, reason] of [
        [{ directory: true }, "A folder already exists at /out/report.pdf."],
        [{ directory: false }, "The requested PDF destination is occupied: /out/report.pdf."]
    ]) {
        const plan = await planDocuments(exact, { images }, { destination, timestamp, advisory: true },
            { destinationNames: { inspectParent: () => "verified", occupant: () => occupant } });
        assert.deepEqual(plan.targets, [{ kind: "exact-file", path: "/out/report.pdf", occupancy: "occupied" }]);
        assert.deepEqual(plan.issues.map(({ code, message }) => [code, message]), [["output-exists", reason]]);
    }
});
