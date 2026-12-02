"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { planDocuments } = require("../../../src/application/planner.js");
const { DEFAULT_SETTINGS } = require("../../../src/core/settings.js");
const { OperationError } = require("../../../src/core/errors.js");

const images = [
    { originalName: "photo.jpg", path: "/a/photo.jpg", folder: "/a/" },
    { originalName: "photo.jpg", path: "/b/photo.jpg", folder: "/b/" }
];
const settings = { ...DEFAULT_SETTINGS, mode: "separate" };
const timestamp = "20261130_112233";

test("an advisory exact directory plan accounts for within-batch collisions without touching the namespace", () => {
    const ports = { outputName: () => "photo.pdf", destinationNames: { inspectParent: () => "verified",
        groups: () => assert.fail("plan compared names in the destination"), distinct: () => assert.fail("plan allocated names"),
        occupied: (path) => path === "/out/photo.pdf" } };
    const plan = planDocuments(settings, { images }, { destination: { kind: "directory", path: "/out" }, timestamp, advisory: true }, ports);
    assert.deepEqual(plan.documents.map(({ destination }) => destination), ["/out/photo.pdf", "/out/photo 2.pdf"]);
    assert.equal(plan.provisionalNames, true);
    assert.deepEqual(plan.issues, []);
    assert.deepEqual(plan.diagnostics, [{ code: "provisional-output-occupied", stage: "planning", params: { path: "/out/photo.pdf" },
        message: "The provisional PDF destination is currently occupied: /out/photo.pdf. Conversion will check the final name." }]);
    const automatic = planDocuments(settings, { images }, { destination: { kind: "beside-sources" }, timestamp, advisory: true }, ports);
    assert.deepEqual(automatic.documents.map(({ destination }) => destination), ["/a/photo.pdf", "/b/photo.pdf"]);
    assert.deepEqual(automatic.diagnostics, []);
});

test("an unavailable or replaced explicit parent aborts before the planner hands execution a target", () => {
    const destination = { kind: "file", path: "/out/photo.pdf" };
    const left = () => { throw Object.assign(new Error("Lost directory"), { code: "ENOENT" }); };
    const plan = (directoryIdentity) => planDocuments(DEFAULT_SETTINGS, { images },
        { destination, timestamp, advisory: false }, { destinationNames: { inspectParent: directoryIdentity, occupied: () => false } });
    assert.throws(() => plan(left), /destination directory could not be verified/u);
    let parent = 0;
    assert.throws(() => plan(() => String(parent += 1)), /destination directory changed after planning: \/out\//u);
});

test("read-only estimates account for secondary collisions after extension disambiguation", () => {
    const { outputNameForSeparate } = require("../../../src/core/naming.js");
    const records = ["photo.jpg", "photo.png", "photo-jpg 2.png", "photo-jpg.png"].map((originalName) => ({ originalName, folder: "/source/" }));
    const plan = planDocuments(settings, { images: records },
        { destination: { kind: "directory", path: "/out" }, timestamp, advisory: true },
        { outputName: outputNameForSeparate, destinationNames: { inspectParent: () => "verified", occupied: () => false } });
    assert.deepEqual(plan.documents.map(({ destination }) => destination), ["/out/photo-jpg.pdf", "/out/photo-png.pdf", "/out/photo-jpg 2.pdf", "/out/photo-jpg 3.pdf"]);
});

test("permission and read-only errors refuse explicit destinations before probing targets", () => {
    const candidates = [
        { kind: "file", path: "/out/file.pdf" },
        { kind: "directory", path: "/out/" }
    ];
    for (const destination of candidates) {
        const mode = destination.kind === "file" ? "combined" : "separate";
        for (const code of ["EACCES", "EPERM", "EROFS", "ENOENT"]) {
            const nativeError = Object.assign(new Error("Native refusal"), { code });
            const names = {
                inspectParent(directory) { assert.equal(directory, "/out/"); throw nativeError; },
                groups() { assert.fail("a denied directory has no name groups"); },
                occupied() { assert.fail("a denied directory cannot be probed"); }
            };
            const intent = { destination, timestamp, advisory: true };
            assert.throws(() => planDocuments({ ...DEFAULT_SETTINGS, mode }, { images }, intent, { destinationNames: names }),
                (error) => {
                    const [issue] = error.issues;
                    assert.equal(error.cause, nativeError);
                    assert.equal(issue.stage, "planning");
                    assert.deepEqual(issue.params, { path: "/out/" });
                    assert.equal(issue.code, code === "ENOENT" ? "destination-unavailable" : "destination-denied");
                    assert.match(issue.message, code === "ENOENT" ? /could not be verified/u : /does not permit/u);
                    return true;
                });
        }
    }
});

test("an unexpected adapter failure is propagated instead of being called a destination refusal", () => {
    const destination = { kind: "file", path: "/out/exact.pdf" };
    const fault = new TypeError("Broken destination adapter");
    const options = { destinationNames: { inspectParent() { throw fault; } } };
    assert.throws(() => planDocuments(DEFAULT_SETTINGS, { images }, { destination, timestamp, advisory: true }, options),
        (error) => error === fault);
    // eslint-disable-next-line no-throw-literal -- A host adapter can throw a non-error value.
    const opaque = { destinationNames: { inspectParent() { throw null; } } };
    assert.throws(() => planDocuments(DEFAULT_SETTINGS, { images }, { destination, timestamp, advisory: true }, opaque),
        (error) => error === null);
});

test("execution probes the destination namespace and publishes the assigned names with verified parent identity", () => {
    const visits = [];
    const names = {
        inspectParent(directory) { visits.push(["parent", directory]); return "folder id"; },
        groups(sources) { visits.push(["groups", sources.map(({ folder }) => folder)]); return [0, 0]; },
        distinct(directory, id, targets) { visits.push(["distinct", directory, id, targets]); return ["/out/one.pdf", "/out/two.pdf"]; },
        occupied(file) { visits.push(["occupied", file]); return file === "/out/two.pdf"; }
    };
    const plan = planDocuments(settings, { images }, { destination: { kind: "directory", path: "/out" }, timestamp, advisory: false },
        { destinationNames: names, outputName: () => "photo.pdf" });
    assert.deepEqual(visits, [["parent", "/out/"], ["groups", ["/out/", "/out/"]],
        ["distinct", "/out/", "folder id", ["/out/photo.pdf", "/out/photo.pdf"]],
        ["occupied", "/out/one.pdf"], ["occupied", "/out/two.pdf"], ["parent", "/out/"]]);
    assert.deepEqual(plan.documents.map(({ destination, exactParent }) => [destination, exactParent]),
        [["/out/one.pdf", "folder id"], ["/out/two.pdf", "folder id"]]);
    assert.equal(plan.provisionalNames, false);
    assert.deepEqual(plan.issues.map(({ code, stage, params }) => [code, stage, params.path]),
        [["output-exists", "publication", "/out/two.pdf"]]);
});

test("advisory batches group names in the destination where the files will actually land", () => {
    const { outputNameForSeparate } = require("../../../src/core/naming.js");
    const records = [
        { originalName: "photo.jpg", path: "/a/photo.jpg", folder: "/a/" },
        { originalName: "photo.png", path: "/b/photo.png", folder: "/b/" },
        { originalName: "other.jpg", path: "/a/other.jpg", folder: "/a/" },
        { originalName: "other.png", path: "/a/other.png", folder: "/a/" }
    ];
    const ports = { outputName: outputNameForSeparate, destinationNames: {
        inspectParent(directory) { assert.equal(directory, "/out/"); return "folder"; }, occupied: () => false
    } };
    const automatic = planDocuments(settings, { images: records }, {
        destination: { kind: "beside-sources" }, timestamp, advisory: true
    }, ports);
    assert.deepEqual(automatic.documents.map(({ destination }) => destination),
        ["/a/photo.pdf", "/b/photo.pdf", "/a/other-jpg.pdf", "/a/other-png.pdf"]);
    const exact = planDocuments(settings, { images: records }, {
        destination: { kind: "directory", path: "/out///" }, timestamp, advisory: true
    }, ports);
    assert.deepEqual(exact.documents.map(({ destination }) => destination),
        ["/out/photo-jpg.pdf", "/out/photo-png.pdf", "/out/other-jpg.pdf", "/out/other-png.pdf"]);
});

test("case and Unicode-equivalent advisory candidates can resolve to different final names", () => {
    const records = ["Café.png", "CAFE\u0301.png"].map((originalName) => ({ originalName, folder: "/a/" }));
    const destination = { kind: "directory", path: "/out" };
    const outputName = ({ originalName }) => originalName.replace(/\.png$/u, ".pdf");
    const occupied = (path) => path === "/out/CAFE\u0301.pdf";
    const destinationNames = { inspectParent: () => "directory", occupied, groups: () => [0, 0],
        distinct: (folder, id, targets) => [targets[0], `${folder}CAFE\u0301 2.pdf`] };
    const plan = (advisory) => planDocuments(settings, { images: records }, { destination, timestamp, advisory }, { destinationNames, outputName });
    assert.deepEqual(plan(true).diagnostics.map(({ params }) => params.path), ["/out/CAFE\u0301.pdf"]);
    assert.deepEqual(plan(false).issues, []);
    assert.deepEqual(plan(false).diagnostics, []);
    assert.deepEqual(plan(false).documents.map((document) => document.destination), ["/out/Café.pdf", "/out/CAFE\u0301 2.pdf"]);
    destinationNames.occupied = () => true;
    assert.equal(plan(false).issues.length, 2, "execution checks occupation even after plan");
});

test("provisional observation errors are distinguished from occupation and unexpected failures", () => {
    const destination = { kind: "directory", path: "/out" };
    let failure = new Error("Metadata is inaccessible");
    const names = { inspectParent: () => "folder", occupied() { throw failure; } };
    const plan = () => planDocuments(settings, { images }, { destination, timestamp, advisory: true },
        { outputName: () => "photo.pdf", destinationNames: names });
    for (const code of ["EACCES", "EPERM", "ENOTDIR", "ENAMETOOLONG", "EIO"]) {
        failure.code = code;
        const observed = plan();
        assert.deepEqual(observed.issues, []);
        assert.deepEqual(observed.diagnostics.map(({ code: note, message }) => [note, message]), [
            ["provisional-occupancy-unavailable", "The provisional PDF destination could not be checked: /out/photo.pdf. Conversion will check the final name."],
            ["provisional-occupancy-unavailable", "The provisional PDF destination could not be checked: /out/photo 2.pdf. Conversion will check the final name."]
        ]);
    }
    failure.code = "UNEXPECTED";
    assert.throws(plan, (error) => error === failure);
    failure = null;
    assert.throws(plan, (error) => error === null);
});

test("a single separate name is definite and reports an occupied exact target before work", () => {
    const visited = [];
    const plan = planDocuments(settings, { images: images.slice(0, 1) },
        { destination: { kind: "directory", path: "/out" }, timestamp, advisory: true },
        { outputName: () => "photo.pdf", destinationNames: {
            inspectParent: () => "folder",
            occupied(file) { visited.push(file); return true; }
        } });
    assert.equal(plan.provisionalNames, false);
    assert.deepEqual(visited, ["/out/photo.pdf"]);
    assert.deepEqual(plan.issues.map(({ code }) => code), ["output-exists"]);
});

test("a destination inspection refusal stays a planning issue even without a native error code", () => {
    const cause = new OperationError("Unverified directory");
    const intent = { destination: { kind: "file", path: "/out/result.pdf" }, timestamp, advisory: true };
    const ports = { destinationNames: { inspectParent() { throw cause; } } };
    assert.throws(() => planDocuments(DEFAULT_SETTINGS, { images }, intent, ports), (error) => {
        assert.equal(error.cause, cause);
        assert.deepEqual(error.issues.map(({ code, stage }) => [code, stage]), [["destination-unavailable", "planning"]]);
        return true;
    });
});
