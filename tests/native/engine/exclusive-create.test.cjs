"use strict";

const assert = require("node:assert/strict");
const { Buffer } = require("node:buffer");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const { destinationOperations } = require("../../../src/engine/publication.js");
const { localFilesystem } = require("../../../src/engine/filesystem.js");

const checkpoint = () => undefined;

test("exclusive create confirms a complete byte match after a flush failure", async (context) => {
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
    assert.equal(result.state, "created");
    assert.equal(fs.readFileSync(target, "utf8"), "validated data");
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

test("exclusive create refuses a parent change before opening the final name", async () => {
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
    const result = await publication.exclusiveCreate(from, to, { expected: publication.facts(from), checkpoint });
    assert.equal(result.state, "unknown");
    assert.equal(fs.existsSync(to), false);
});

test("Stop leaves an unrelated replacement and reports its path", async (context) => {
    using work = fs.mkdtempDisposableSync(path.join(os.tmpdir(), "iftp-claim-"));
    const base = fs.realpathSync.native(work.path).replaceAll("\\", "/");
    const from = `${base}/staged.pdf`;
    const to = `${base}/out.pdf`;
    fs.writeFileSync(from, "validated data");
    const { publication } = destinationOperations(localFilesystem());
    const { open } = fs.promises;
    const stop = new (require("../../../src/core/errors.js").UserCanceled)();
    context.mock.method(fs.promises, "open", async (file, ...args) => {
        const handle = await open(file, ...args);
        if (file === to) {
            handle.sync = () => {
                fs.ftruncateSync(handle.fd, 0);
                const replacement = Buffer.from("unrelated replacement");
                fs.writeSync(handle.fd, replacement, 0, replacement.length, 0);
                return Promise.reject(stop);
            };
        }
        return handle;
    });
    await assert.rejects(() => publication.exclusiveCreate(from, to, {
        expected: publication.facts(from), checkpoint
    }), (error) => {
        assert.equal(error.cause, stop);
        assert.equal(error.issues.at(-1).message, `A file already at ${to} was left unchanged. Check it before opening or removing it.`);
        return true;
    });
    assert.equal(fs.readFileSync(to, "utf8"), "unrelated replacement");
});

test("exclusive create checks the parent again after claiming the name", async (context) => {
    using work = fs.mkdtempDisposableSync(path.join(os.tmpdir(), "iftp-claim-"));
    const base = fs.realpathSync.native(work.path).replaceAll("\\", "/");
    const from = `${base}/staged.pdf`;
    const parent = `${base}/destination`;
    const to = `${parent}/out.pdf`;
    fs.mkdirSync(parent);
    fs.writeFileSync(from, "validated data");
    const files = localFilesystem();
    const expectedParent = files.directoryIdentity(parent);
    let observations = 0;
    const observedFiles = process.platform === "win32" ? { ...files,
        directoryIdentity(directory) {
            observations += 1;
            return observations <= 2 ? files.directoryIdentity(directory) : "replaced";
        } } : files;
    const { publication } = destinationOperations(observedFiles);
    const { open } = fs.promises;
    context.mock.method(fs.promises, "open", async (file, ...args) => {
        const handle = await open(file, ...args);
        if (file === to && process.platform !== "win32") {
            fs.renameSync(parent, `${base}/original`);
            fs.mkdirSync(parent);
            fs.writeFileSync(to, "unrelated replacement");
        }
        return handle;
    });
    const result = await publication.exclusiveCreate(from, to, {
        expected: publication.facts(from), expectedParent, checkpoint
    });
    assert.equal(result.state, "unknown");
    assert.match(result.diagnostic.message, /identity could not be confirmed/u);
    if (process.platform === "win32") {
        assert.equal(fs.existsSync(to), false);
    } else {
        assert.equal(fs.readFileSync(to, "utf8"), "unrelated replacement");
        assert.equal(fs.statSync(`${base}/original/out.pdf`).size, 0);
    }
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

test("exclusive create can confirm a full copy when the original descriptor reports incomplete facts", async (context) => {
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
            assert.equal(result.state, "created");
            assert.equal(fs.readFileSync(to, "utf8"), "validated data");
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

test("exclusive create leaves an unverified claim when the validated workspace PDF no longer matches", async () => {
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
        assert.equal(fs.statSync(to).size, 0);
        fs.unlinkSync(to);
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

test("exclusive create records its claim and confirms a full copy", async () => {
    for (const volume of [null, { uuid: "test-volume", root: false }]) {
        using work = fs.mkdtempDisposableSync(path.join(os.tmpdir(), "iftp-claim-"));
        const base = fs.realpathSync.native(work.path).replaceAll("\\", "/");
        const from = `${base}/staged.pdf`;
        const to = `${base}/out.pdf`;
        fs.writeFileSync(from, "validated data");
        const mac = volume ? { request: () => Promise.resolve(volume) } : null;
        const { publication } = destinationOperations(localFilesystem(), mac);
        const records = [];
        const result = await publication.exclusiveCreate(from, to, {
            expected: publication.facts(from), checkpoint, rememberClaim: (claim) => records.push(claim)
        });
        assert.equal(result.state, "created");
        assert.equal(result.strategy, "exclusive-create");
        assert.equal(result.actual, to);
        assert.equal(result.volumeUUID, volume?.uuid);
        assert.equal(records.length, 1);
        assert.equal(records[0].path, to);
        assert.equal(records[0].strategy, "exclusive-create");
        assert.equal(records[0].volume?.uuid, volume?.uuid);
        assert.equal(fs.readFileSync(to, "utf8"), "validated data");
    }
});
