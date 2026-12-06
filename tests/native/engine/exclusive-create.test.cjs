"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const { destinationOperations } = require("../../../src/engine/publication.js");
const { localFilesystem } = require("../../../src/engine/filesystem.js");

const checkpoint = () => undefined;

test("exclusive create removes its own file after a flush failure", async (context) => {
    using work = fs.mkdtempDisposableSync(path.join(os.tmpdir(), "iftp-claim-"));
    const base = fs.realpathSync.native(work.path).replaceAll("\\", "/");
    const staged = `${base}/staged.pdf`;
    const target = `${base}/out.pdf`;
    fs.writeFileSync(staged, "validated data");
    const { publication } = destinationOperations(localFilesystem());
    const { open } = fs.promises;
    context.mock.method(fs.promises, "open", async (file, ...args) => {
        const handle = await open(file, ...args);
        if (file === target) {
            handle.sync = () => Promise.reject(Object.assign(new Error("Native ENOSPC."), { code: "ENOSPC" }));
        }
        return handle;
    });
    const result = await publication.exclusiveCreate(staged, target, {
        expected: publication.facts(staged), checkpoint
    });
    assert.equal(result.state, "denied");
    assert.equal(result.filesystem, "no-space");
    assert.equal(result.diagnostic.code, "ENOSPC");
    assert.equal(fs.existsSync(target), false);
    assert.equal(fs.readFileSync(staged, "utf8"), "validated data");
});

test("exclusive create respects Stop and refuses a changed expected parent", async () => {
    using work = fs.mkdtempDisposableSync(path.join(os.tmpdir(), "iftp-claim-"));
    const base = fs.realpathSync.native(work.path).replaceAll("\\", "/");
    const { publication } = destinationOperations(localFilesystem());
    const from = `${base}/staged.pdf`;
    const to = `${base}/out.pdf`;
    fs.writeFileSync(from, "validated data");
    const expected = publication.facts(from);
    await assert.rejects(() => publication.exclusiveCreate(from, to, { expected, expectedParent: "replaced", checkpoint }),
        /destination.*changed/iu);
    const { UserCanceled } = require("../../../src/core/errors.js");
    const stop = new UserCanceled();
    await assert.rejects(() => publication.exclusiveCreate(from, to, { expected, checkpoint() { throw stop; } }), stop);
    assert.deepEqual(fs.readdirSync(base), ["staged.pdf"]);
});

test("exclusive create checks the parent again after claiming the name", async () => {
    using work = fs.mkdtempDisposableSync(path.join(os.tmpdir(), "iftp-claim-"));
    const base = fs.realpathSync.native(work.path).replaceAll("\\", "/");
    const from = `${base}/staged.pdf`;
    const to = `${base}/out.pdf`;
    fs.writeFileSync(from, "validated data");
    const files = localFilesystem();
    let observations = 0;
    const directoryIdentity = (directory) => {
        observations += 1;
        return observations === 1 ? files.directoryIdentity(directory) : "replaced";
    };
    const { publication } = destinationOperations({ ...files, directoryIdentity });
    const result = await publication.exclusiveCreate(from, to, {
        expected: publication.facts(from), expectedParent: files.directoryIdentity(base), checkpoint
    });
    assert.equal(result.state, "unknown");
    assert.match(result.diagnostic.message, /identity could not be confirmed/u);
    assert.equal(fs.statSync(to).size, 0);
});

test("exclusive create leaves an unrelated replacement and handles a missing claim", async (context) => {
    using work = fs.mkdtempDisposableSync(path.join(os.tmpdir(), "iftp-claim-"));
    const base = fs.realpathSync.native(work.path).replaceAll("\\", "/");
    const from = `${base}/staged.pdf`;
    const to = `${base}/out.pdf`;
    fs.writeFileSync(from, "validated data");
    const { publication } = destinationOperations(localFilesystem());
    for (const replace of [false, true]) {
        const { open } = fs.promises;
        const fault = context.mock.method(fs.promises, "open", async (file, ...args) => {
            const handle = await open(file, ...args);
            if (file === to) {
                handle.sync = () => {
                    fs.renameSync(to, `${to}.moved`);
                    if (replace) { fs.writeFileSync(to, "unrelated replacement"); }
                    return Promise.reject(Object.assign(new Error("Native ENOSPC."), { code: "ENOSPC" }));
                };
            }
            return handle;
        });
        try {
            const result = await publication.exclusiveCreate(from, to, { expected: publication.facts(from), checkpoint });
            assert.equal(result.state, "denied");
            if (replace) { assert.equal(fs.readFileSync(to, "utf8"), "unrelated replacement"); }
            else { assert.equal(fs.existsSync(to), false); }
            assert.equal(fs.readFileSync(`${to}.moved`, "utf8"), "validated data");
            fs.unlinkSync(`${to}.moved`);
        } finally { fault.mock.restore(); }
    }
});

test("exclusive create refuses unconfirmed final descriptor facts", async (context) => {
    using work = fs.mkdtempDisposableSync(path.join(os.tmpdir(), "iftp-claim-"));
    const base = fs.realpathSync.native(work.path).replaceAll("\\", "/");
    const from = `${base}/staged.pdf`;
    const to = `${base}/out.pdf`;
    fs.writeFileSync(from, "validated data");
    const { publication } = destinationOperations(localFilesystem());
    for (const discrepancy of [{ ino: 0n }, { size: 0n }]) {
        const { open } = fs.promises;
        const fault = context.mock.method(fs.promises, "open", async (file, ...args) => {
            const handle = await open(file, ...args);
            if (file === to) {
                const stat = handle.stat.bind(handle);
                handle.sync = async () => { await Promise.resolve(); handle.stat = async (options) => Object.assign(await stat(options), discrepancy); };
            }
            return handle;
        });
        try {
            const result = await publication.exclusiveCreate(from, to, { expected: publication.facts(from), checkpoint });
            assert.equal(result.state, "unknown");
            assert.match(result.diagnostic.message, /identity could not be confirmed/u);
            assert.equal(fs.existsSync(to), Object.hasOwn(discrepancy, "ino"));
            if (fs.existsSync(to)) { fs.unlinkSync(to); }
        } finally { fault.mock.restore(); }
    }
});

test("exclusive create refuses a reported collision without an occupied name", async (context) => {
    using work = fs.mkdtempDisposableSync(path.join(os.tmpdir(), "iftp-claim-"));
    const base = fs.realpathSync.native(work.path).replaceAll("\\", "/");
    const from = `${base}/staged.pdf`;
    const to = `${base}/out.pdf`;
    fs.writeFileSync(from, "validated data");
    const { publication } = destinationOperations(localFilesystem());
    const { open } = fs.promises;
    const fault = Object.assign(new Error("Reported collision."), { code: "EEXIST" });
    context.mock.method(fs.promises, "open", (file, ...args) => file === to ? Promise.reject(fault) : open(file, ...args));
    const result = await publication.exclusiveCreate(from, to, { expected: publication.facts(from), checkpoint });
    assert.equal(result.state, "unknown");
    assert.equal(fs.existsSync(to), false);
});

test("exclusive create removes its claim if the validated workspace PDF no longer matches", async () => {
    using work = fs.mkdtempDisposableSync(path.join(os.tmpdir(), "iftp-claim-"));
    const base = fs.realpathSync.native(work.path).replaceAll("\\", "/");
    const from = `${base}/staged.pdf`;
    const to = `${base}/out.pdf`;
    fs.writeFileSync(from, "validated data");
    const { publication } = destinationOperations(localFilesystem());
    const expected = publication.facts(from);
    for (const change of [{ identity: "replaced" }, { size: 2 }]) {
        const observed = await publication.exclusiveCreate(from, to, { expected: { ...expected, ...change }, checkpoint });
        assert.equal(observed.state, "unknown");
        assert.match(observed.diagnostic.message, /original.*could not be verified/iu);
        assert.equal(fs.existsSync(to), false);
    }
});

test("Windows unsupported rename leaves an occupied name eligible for exclusive-create collision handling", async () => {
    using work = fs.mkdtempDisposableSync(path.join(os.tmpdir(), "iftp-claim-"));
    const base = fs.realpathSync.native(work.path).replaceAll("\\", "/");
    const from = `${base}/staged.pdf`;
    const to = `${base}/out.pdf`;
    fs.writeFileSync(from, "validated data");
    fs.writeFileSync(to, "unrelated replacement");
    const diagnostic = { ok: false, code: 50 };
    const { publication } = destinationOperations(localFilesystem(), null, { move: () => Promise.resolve(diagnostic) });
    assert.deepEqual(await publication.rename(from, to), { state: "unsupported", filesystem: "unsupported", diagnostic });
    assert.equal((await publication.exclusiveCreate(from, to, { expected: publication.facts(from), checkpoint })).state, "exists");
    assert.equal(fs.readFileSync(to, "utf8"), "unrelated replacement");
});
