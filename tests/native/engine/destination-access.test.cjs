"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const { execFileSync } = require("node:child_process");
const { destinationOperations } = require("../../../src/engine/publication.js");
const { localFilesystem } = require("../../../src/engine/filesystem.js");
const { resolvedPath } = require("../../../src/engine/paths.js");

test("preflight refuses a changed or unidentified destination", async () => {
    using area = fs.mkdtempDisposableSync(path.join(os.tmpdir(), "iftp-destination-"));
    const base = fs.realpathSync.native(area.path).replaceAll("\\", "/");
    const route = path.join(base, "destination").replaceAll("\\", "/");
    const { destinationNames } = destinationOperations(localFilesystem());
    assert.throws(() => resolvedPath(`${route}\0`, true, "directory"), { problem: "invalid-path-characters" });
    fs.writeFileSync(route, "");
    await assert.rejects(() => destinationNames.inspectParent(route), { problem: "not-a-folder" });
    assert.throws(() => resolvedPath(route, true, "directory"), { problem: "not-a-folder" });
    fs.unlinkSync(route);
    await assert.rejects(() => destinationNames.inspectParent(route), { problem: "missing" });
    fs.mkdirSync(route);
    assert.equal(await destinationNames.inspectParent(route), localFilesystem().directoryIdentity(route));
    const alias = path.join(base, "alias").replaceAll("\\", "/");
    fs.symlinkSync(route, alias, process.platform === "win32" ? "junction" : "dir");
    await assert.rejects(() => destinationNames.inspectParent(alias), /could not be verified/iu);
    const { destinationNames: unverified } = destinationOperations({ checked: () => ({ kind: "directory" }) });
    await assert.rejects(() => unverified.inspectParent(route), /could not be verified/iu);
});

test("preflight distinguishes read-only and denied destinations from an I/O fault", async (context) => {
    using area = fs.mkdtempDisposableSync(path.join(os.tmpdir(), "iftp-destination-"));
    const base = fs.realpathSync.native(area.path).replaceAll("\\", "/");
    const { accessSync, constants } = fs;
    const { destinationNames } = destinationOperations(localFilesystem());
    const readOnly = Object.assign(new Error("read-only volume"), { code: "EROFS" });
    const denied = Object.assign(new Error("permission denied"), { code: "EACCES" });
    const fault = Object.assign(new Error("lost volume"), { code: "EIO" });
    for (const [error, expected] of [[denied, { problem: "not-writable", cause: denied }],
        [readOnly, { problem: "read-only", cause: readOnly }], [fault, { problem: "unreadable", cause: fault }]]) {
        const probe = context.mock.method(fs, "accessSync", (target, mode) => {
            if (target === base && mode === constants.W_OK) { throw error; }
            return accessSync(target, mode);
        });
        try { await assert.rejects(() => destinationNames.inspectParent(base), expected); }
        finally { probe.mock.restore(); }
    }
});

test("a staging folder cannot be published as a regular PDF", { skip: process.platform === "win32" }, () => {
    using area = fs.mkdtempDisposableSync(path.join(os.tmpdir(), "iftp-destination-"));
    const base = fs.realpathSync.native(area.path);
    const staged = path.join(base, "staged.pdf");
    const output = path.join(base, "out.pdf");
    fs.mkdirSync(staged, { mode: 0o700 });
    const { publication } = destinationOperations(localFilesystem());
    assert.equal(publication.link(staged, output).state, "unknown");
    assert.equal(fs.statSync(staged).mode % 512, 0o700);
    assert.equal(fs.existsSync(output), false);
});

test("a named pipe cannot act as a destination folder", { skip: process.platform === "win32" }, async () => {
    using area = fs.mkdtempDisposableSync(path.join(os.tmpdir(), "iftp-destination-"));
    const pipe = path.join(fs.realpathSync.native(area.path), "pipe");
    execFileSync("mkfifo", [pipe]);
    const { destinationNames } = destinationOperations(localFilesystem());
    await assert.rejects(() => destinationNames.inspectParent(pipe), { problem: "not-a-folder" });
});

test("failure to create a staging directory reports the filesystem cause without a native path in the message", (context) => {
    using scratch = fs.mkdtempDisposableSync(path.join(os.tmpdir(), "iftp-destination-"));
    const base = fs.realpathSync.native(scratch.path).replaceAll("\\", "/");
    const { operations } = destinationOperations(localFilesystem());
    const area = operations.stagingArea(`${base}/output.pdf`);
    const { mkdirSync } = fs;
    const fault = Object.assign(new Error(`Native ENOSPC for ${area.directory}`), { code: "ENOSPC" });
    context.mock.method(fs, "mkdirSync", (directory, options) => {
        if (directory === area.directory) { throw fault; }
        return mkdirSync(directory, options);
    });
    assert.throws(() => operations.openStaging(area), (error) => {
        assert.equal(error.message, "The destination volume has insufficient free space.");
        assert.deepEqual(error.issues[0].diagnostic, { code: "ENOSPC", message: fault.message });
        return true;
    });
    assert.equal(fs.existsSync(area.directory), false);
});

test("an unobservable destination occupant remains unknown and unexpected faults propagate", (context) => {
    using scratch = fs.mkdtempDisposableSync(path.join(os.tmpdir(), "iftp-destination-"));
    const target = path.join(scratch.path, "target.pdf");
    const { destinationNames } = destinationOperations(localFilesystem());
    const { lstatSync } = fs;
    let failure = Object.assign(new Error("Observation denied."), { code: "EACCES" });
    context.mock.method(fs, "lstatSync", (file, ...args) => {
        if (file === target) { throw failure; }
        return lstatSync(file, ...args);
    });
    assert.equal(destinationNames.occupant(target), undefined);
    failure = new TypeError("Unexpected observation failure.");
    assert.throws(() => destinationNames.occupant(target), (error) => error === failure);
});
