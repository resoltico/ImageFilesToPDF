"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const { destinationOperations } = require("../../../src/engine/publication.js");
const { localFilesystem } = require("../../../src/engine/filesystem.js");
const { readJournal, rememberStaging, updateJournal, writeNew } = require("../../../src/engine/workspace-journal.js");

function fixture(directory) {
    return {
        version: 1, file: "staged-0.pdf", intended: path.join(directory, "out.pdf"), pages: 1, claim: null, staging: []
    };
}

test("workspace recovery records refuse unrecognized shapes and unowned locations", () => {
    using scratch = fs.mkdtempDisposableSync(path.join(os.tmpdir(), "iftp-recovery-record-"));
    const directory = scratch.path;
    const file = path.join(directory, "retain");
    const valid = fixture(directory);
    const staging = { directory: path.join(directory, ".ImageFilesToPDF-12345678-1234-1234-1234-123456789abc").replaceAll("\\", "/"), owned: "1:50" };
    assert.equal(readJournal(directory), null);
    for (const change of [
        null, { version: 2 }, { file: 7 }, { file: "../elsewhere.pdf" },
        { intended: "relative.pdf" }, { intended: path.join(directory, "nul\0.pdf") }, { intended: 0 },
        { pages: 0 }, { pages: 1.5 }, { claim: "relative.pdf" }, { published: "relative.pdf" }, { recoveryClaim: "relative.pdf" }, { discarded: false }, { discarded: true, published: valid.intended }, { staging: undefined }, { staging: [null] },
        { staging: [{ directory: "relative", owned: "1:50" }] },
        { staging: [{ directory: path.join(directory, "not-staging"), owned: "1:50" }] },
        { staging: [{ ...staging, owned: 50 }] }, { staging: [{ ...staging, fileIdentity: true }] }
    ]) {
        fs.writeFileSync(file, JSON.stringify(change === null ? change : { ...valid, ...change }));
        assert.throws(() => readJournal(directory), /recovery record.*could not be read/u);
    }
    fs.writeFileSync(file, JSON.stringify({ ...valid, claim: valid.intended, staging }));
    assert.throws(() => readJournal(directory), /recovery record/u);
    const saved = { ...valid, claim: valid.intended, recoveryClaim: valid.intended, discarded: true, staging: [{ ...staging, fileIdentity: "1:51" }] };
    fs.writeFileSync(file, JSON.stringify(saved));
    assert.deepEqual(readJournal(directory), saved);
    fs.writeFileSync(file, "x".repeat(1048577));
    assert.throws(() => readJournal(directory), /recovery record/u);
    fs.unlinkSync(file);
    fs.mkdirSync(file);
    assert.throws(() => readJournal(directory), /recovery record/u);
});

test("recovery records never accept a linked marker and a failed replacement leaves their bytes intact", (context) => {
    using scratch = fs.mkdtempDisposableSync(path.join(os.tmpdir(), "iftp-recovery-record-"));
    const directory = scratch.path;
    const file = path.join(directory, "retain");
    const alias = path.join(directory, "alias");
    const valid = fixture(directory);
    assert.throws(() => updateJournal(undefined, () => valid), /ownership/u);
    assert.throws(() => updateJournal(directory, () => valid), /recovery record/u);
    writeNew(file, JSON.stringify(valid));
    fs.linkSync(file, alias);
    assert.throws(() => readJournal(directory), /recovery record/u);
    fs.unlinkSync(alias);

    const { renameSync } = fs;
    const restore = context.mock.method(fs, "renameSync", (from, to) => {
        if (to === `${directory}/retain`) { throw new Error("Cannot replace journal."); }
        return renameSync(from, to);
    });
    try {
        assert.throws(() => updateJournal(directory, (record) => ({ ...record, claim: valid.intended })), /Cannot replace journal/u);
        assert.deepEqual(readJournal(directory), valid);
        assert.deepEqual(fs.readdirSync(directory), ["retain"]);
    } finally { restore.mock.restore(); }
    const area = { directory: path.join(directory, ".ImageFilesToPDF-12345678-1234-1234-1234-123456789abc").replaceAll("\\", "/"), owned: "" };
    updateJournal(directory, (record) => rememberStaging(record, area));
    updateJournal(directory, (record) => rememberStaging(record, { ...area, owned: "1:50" }));
    assert.deepEqual(readJournal(directory).staging, [{ ...area, owned: "1:50" }]);
});

test("a recorded staging directory that was already removed needs no cleanup", () => {
    using scratch = fs.mkdtempDisposableSync(path.join(os.tmpdir(), "iftp-recovery-record-"));
    const { operations } = destinationOperations(localFilesystem());
    const area = operations.stagingArea(path.join(scratch.path, "output.pdf").replaceAll("\\", "/"));
    assert.deepEqual(operations.recoverStaging(area), []);
});

test("unavailable staging observations report cleanup without concealing an unexpected fault", (context) => {
    using scratch = fs.mkdtempDisposableSync(path.join(os.tmpdir(), "iftp-recovery-record-"));
    const { operations } = destinationOperations(localFilesystem());
    const area = operations.stagingArea(path.join(scratch.path, "output.pdf").replaceAll("\\", "/"));
    const { lstatSync } = fs;
    let fault = Object.assign(new Error("Cannot read the staging entry."), { code: "EIO" });
    context.mock.method(fs, "lstatSync", (file, ...args) => {
        if (file === area.directory) { throw fault; }
        return lstatSync(file, ...args);
    });
    const [issue] = operations.recoverStaging(area);
    assert.equal(issue.code, "cleanup");
    assert.equal(issue.message, "A staging entry could not be safely removed.");
    assert.deepEqual(issue.diagnostic, { path: area.directory, message: "Cannot read the staging entry." });
    fault = new TypeError("Invalid filesystem call.");
    assert.throws(() => operations.recoverStaging(area), fault);
});

test("private recovery lookup distinguishes absence, operational failure and an unexpected fault", (context) => {
    using scratch = fs.mkdtempDisposableSync(path.join(os.tmpdir(), "iftp-recovery-record-"));
    const { publication } = destinationOperations(localFilesystem());
    const candidate = path.join(scratch.path, "staged-0.pdf");
    assert.equal(publication.recoveryFacts(candidate), null);
    fs.writeFileSync(candidate, "PDF fixture");
    assert.equal(publication.recoveryFacts(candidate).size, 11);
    const { lstatSync } = fs;
    let fault = Object.assign(new Error("Cannot read the candidate entry."), { code: "EIO" });
    context.mock.method(fs, "lstatSync", (file, ...args) => {
        if (file === candidate) { throw fault; }
        return lstatSync(file, ...args);
    });
    assert.throws(() => publication.recoveryFacts(candidate), (error) => {
        assert.equal(error.message, "An interrupted PDF could not be verified and remains in private storage.");
        assert.deepEqual(error.diagnostic, { path: candidate, code: "EIO", message: fault.message });
        return true;
    });
    fault = new TypeError("Invalid candidate lookup.");
    assert.throws(() => publication.recoveryFacts(candidate), (error) => error === fault);
});
