"use strict";

const assert = require("node:assert/strict");
const { Buffer } = require("node:buffer");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const { OperationError, UserCanceled } = require("../../../src/core/errors.js");
const { localFilesystem, pdfEntryFacts, pdfFacts } = require("../../../src/engine/filesystem.js");
const { destinationOperations } = require("../../../src/engine/publication.js");
const { comparePublishedCopies } = require("../../../src/engine/publication-verification.js");

function fixture(directory) {
    const paths = { staged: path.join(directory, "private.pdf"), final: path.join(directory, "public.pdf") };
    const bytes = Buffer.alloc(1048592, 0x61);
    fs.writeFileSync(paths.staged, bytes);
    fs.copyFileSync(paths.staged, paths.final);
    const evidence = () => ({ original: pdfFacts(paths.staged), publicCopy: pdfFacts(paths.final) });
    return { paths, bytes, evidence };
}

test("the comparison checks every block of separate files and allows restored bytes", async () => {
    using scratch = fs.mkdtempDisposableSync(path.join(os.tmpdir(), "iftp-compare-copies-"));
    const { paths, bytes, evidence } = fixture(scratch.path);
    const compare = () => comparePublishedCopies(paths, evidence(), () => undefined);
    assert.equal(await compare(), true);
    const version = fs.statSync(paths.final);
    const damaged = Buffer.from(bytes);
    damaged[damaged.length - 1] = 0x62;
    fs.writeFileSync(paths.final, damaged);
    fs.utimesSync(paths.final, version.atime, version.mtime);
    assert.equal(await compare(), false);
    assert.deepEqual(fs.readFileSync(paths.final), damaged);
    assert.deepEqual(fs.readFileSync(paths.staged), bytes);
    fs.writeFileSync(paths.final, bytes);
    fs.appendFileSync(paths.final, "extra bytes");
    assert.equal(await compare(), false);
    fs.writeFileSync(paths.final, bytes);
    assert.equal(await compare(), true);
});

test("comparison refuses changed observations and preserves I/O detail and cancellation", async () => {
    using scratch = fs.mkdtempDisposableSync(path.join(os.tmpdir(), "iftp-compare-copies-"));
    const { paths, evidence } = fixture(scratch.path);
    const compare = (facts, checkpoint = () => undefined) => comparePublishedCopies(paths, facts, checkpoint);
    const expected = evidence();
    assert.equal(await compare({ ...expected, original: { ...expected.original, identity: "other" } }), false);
    assert.equal(await compare({ ...expected, publicCopy: { ...expected.publicCopy, identity: "other" } }), false);
    const canceled = new UserCanceled();
    await assert.rejects(() => compare(expected, () => { throw canceled; }), canceled);
    fs.unlinkSync(paths.final);
    await assert.rejects(() => compare(expected), (error) => {
        assert.equal(error.message, "The original PDF could not be verified and was not removed.");
        assert.equal(error.diagnostic.path, paths.final);
        assert.equal(error.cause.code, "ENOENT");
        assert.match(error.diagnostic.message, /ENOENT/u);
        return true;
    });
});

test("a short read or unexpected fault cannot confirm publication bytes", async (context) => {
    using scratch = fs.mkdtempDisposableSync(path.join(os.tmpdir(), "iftp-compare-copies-"));
    const { paths, evidence } = fixture(scratch.path);
    const { open } = fs.promises;
    const read = { fault: null };
    context.mock.method(fs.promises, "open", async (file, ...args) => {
        const handle = await open(file, ...args);
        if (file === paths.staged) {
            handle.read = () => read.fault ? Promise.reject(read.fault) : Promise.resolve({ bytesRead: 0 });
        }
        return handle;
    });
    assert.equal(await comparePublishedCopies(paths, evidence(), () => undefined), false);
    const unexpected = new TypeError("Unexpected read failure.");
    Object.assign(read, { fault: unexpected });
    await assert.rejects(() => comparePublishedCopies(paths, evidence(), () => undefined), unexpected);
    const fault = new OperationError("The copy changed during observation.");
    Object.assign(read, { fault });
    await assert.rejects(() => comparePublishedCopies(paths, evidence(), () => undefined), (error) => {
        assert.equal(error.cause, fault);
        assert.equal(error.diagnostic.message, fault.message);
        return true;
    });
});


test("PDF entry facts preserve the live identity when birth time is unavailable", () => {
    const stats = { isFile: () => true, dev: 1n, ino: 2n, size: 12n, mtimeNs: 123n, birthtimeNs: 0n };
    assert.deepEqual(pdfEntryFacts(stats), { identity: "1:2", size: 12, version: "123", entryIdentity: null });
});

test("publication refuses a file size that cannot be represented exactly", (context) => {
    using scratch = fs.mkdtempDisposableSync(path.join(os.tmpdir(), "iftp-compare-copies-"));
    const target = path.join(scratch.path, "target.pdf");
    fs.writeFileSync(target, "pdf");
    const { lstatSync } = fs;
    context.mock.method(fs, "lstatSync", (file, ...args) => {
        const stats = lstatSync(file, ...args);
        return file === target ? Object.assign(stats, { size: BigInt(Number.MAX_SAFE_INTEGER) + 1n }) : stats;
    });
    assert.deepEqual(pdfFacts(target), { identity: "", size: -1 });
    assert.deepEqual(pdfFacts(scratch.path), { identity: "", size: -1 });
});

test("a complete publication listing can establish the canonically equivalent stored name", (context) => {
    using scratch = fs.mkdtempDisposableSync(path.join(os.tmpdir(), "iftp-compare-copies-"));
    const base = fs.realpathSync.native(scratch.path).replaceAll("\\", "/");
    const requested = `${base}/\u00e9.pdf`;
    const stored = `${base}/e\u0301.pdf`;
    fs.writeFileSync(stored, "pdf");
    if (!fs.existsSync(requested)) { fs.linkSync(stored, requested); }
    const { publication } = destinationOperations(localFilesystem());
    const expected = publication.facts(requested);
    const { readdirSync } = fs;
    context.mock.method(fs, "readdirSync", (directory, options) => {
        if (directory === `${base}/` && options?.encoding === "buffer") { return [Buffer.from("e\u0301.pdf")]; }
        return readdirSync(directory, options);
    });
    assert.equal(publication.actualPath(requested, expected), stored);
});
