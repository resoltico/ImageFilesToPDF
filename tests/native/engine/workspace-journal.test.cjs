"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const { destinationOperations } = require("../../../src/engine/publication.js");
const { localFilesystem } = require("../../../src/engine/filesystem.js");
const { readJournal, rememberStaging, replaceUnreadableJournal, updateJournal, writeNew } = require("../../../src/engine/workspace-journal.js");

function fixture(directory) {
    return {
        version: 9, file: "staged-0.pdf", intended: path.join(directory, "out.pdf"), pages: 1, claim: null, staging: []
    };
}

test("workspace recovery records refuse unrecognized shapes and unowned locations", () => {
    using scratch = fs.mkdtempDisposableSync(path.join(os.tmpdir(), "iftp-recovery-record-"));
    const directory = scratch.path;
    const file = path.join(directory, "retain");
    const valid = fixture(directory);
    const staging = { directory: path.join(directory, ".ImageFilesToPDF-12345678-1234-1234-1234-123456789abc").replaceAll("\\", "/"), parentIdentity: "1:49:123", volume: null, owned: "1:50:124" };
    const original = { identity: "1:2", size: 12, version: "123", entryIdentity: "1:2:456" };
    const published = { path: valid.intended, original, publicCopy: original, volumeUUID: null };
    assert.equal(readJournal(directory), null);
    for (const change of [
        null, { version: "9" }, { file: 7 }, { file: "../elsewhere.pdf" },
        { intended: "relative.pdf" }, { intended: path.join(directory, "nul\0.pdf") }, { intended: 0 },
        { pages: 0 }, { pages: 1.5 }, { claim: undefined }, { claim: "relative.pdf" },
        { claim: { path: valid.intended, strategy: "exclusive-create", parentIdentity: "bad", volume: null } },
        { claim: { path: valid.intended, strategy: "exclusive-create", parentIdentity: "1:2:3", volume: undefined } },
        { claim: { path: valid.intended, strategy: "exclusive-create", parentIdentity: "1:2:3", volume: { uuid: "", root: true } } },
        { claim: { path: valid.intended, strategy: "hard-link", parentIdentity: "bad" } },
        { claim: { path: valid.intended, strategy: "unsupported", parentIdentity: "1:2" } },
        { published: "relative.pdf" }, { published: { ...published, original: undefined } },
        { published: { ...published, original: { ...published.original, version: undefined } } },
        { published: { ...published, publicCopy: undefined } },
        { published: null }, { published: { ...published, volumeUUID: 1 } }, { published: { ...published, volumeUUID: "" } },
        { published: { ...published, volumeUUID: "volume", publicCopy: { ...original, entryIdentity: null } } },
        { published: { ...published, original: { ...published.original, entryIdentity: "unverified" } } },
        { recoveryClaim: "relative.pdf" }, { discarded: false }, { discarded: true, published }, { staging: undefined }, { staging: [null] },
        { staging: [{ directory: "relative", owned: "1:50:124" }] },
        { staging: [{ directory: path.join(directory, "not-staging"), owned: "1:50:124" }] },
        { staging: [{ ...staging, owned: 50 }] }, { staging: [{ ...staging, fileIdentity: true }] },
        { staging: [{ ...staging, parentIdentity: undefined }] }, { staging: [{ ...staging, parentIdentity: "" }] },
        { staging: [{ ...staging, volume: undefined }] }, { staging: [{ ...staging, volume: "" }] },
        { staging: [{ ...staging, volume: { uuid: "volume" } }] }, { staging: [{ ...staging, volume: { uuid: "", root: true } }] }
    ]) {
        fs.writeFileSync(file, JSON.stringify(change === null ? change : { ...valid, ...change }));
        assert.throws(() => readJournal(directory), /Files from an earlier run at .* could not be checked/u);
    }
    fs.writeFileSync(file, JSON.stringify({ ...valid, claim: valid.intended, staging }));
    assert.throws(() => readJournal(directory), /Files from an earlier run at /u);
    fs.writeFileSync(file, JSON.stringify({ ...valid, published }));
    assert.deepEqual(readJournal(directory).published, published);
    fs.writeFileSync(file, JSON.stringify({ ...valid, pages: null }));
    assert.equal(readJournal(directory).pages, null);
    const saved = { ...valid,
        claim: { path: valid.intended, strategy: "exclusive-create", parentIdentity: "1:49:123", volume: null },
        recoveryClaim: { path: valid.intended, strategy: "hard-link", parentIdentity: "1:49" },
        discarded: original, staging: [{ ...staging, fileIdentity: "1:51:125" }] };
    fs.writeFileSync(file, JSON.stringify(saved));
    assert.deepEqual(readJournal(directory), saved);
    fs.writeFileSync(file, "x".repeat(1048577));
    assert.throws(() => readJournal(directory), /Files from an earlier run at /u);
    fs.unlinkSync(file);
    fs.mkdirSync(file);
    assert.throws(() => readJournal(directory), /Files from an earlier run at /u);
});

test("an unvalidated recovery record cannot include staging or any publication outcome", () => {
    using scratch = fs.mkdtempDisposableSync(path.join(os.tmpdir(), "iftp-recovery-record-"));
    const file = path.join(scratch.path, "retain");
    const record = { ...fixture(scratch.path), validationPending: true };
    const claim = { path: record.intended, strategy: "hard-link", parentIdentity: "1:49" };
    const facts = { identity: "1:2", size: 12, version: "123", entryIdentity: "1:2:456" };
    const published = { path: record.intended, original: facts, publicCopy: facts, volumeUUID: null };
    const staging = { directory: path.join(scratch.path, ".ImageFilesToPDF-12345678-1234-1234-1234-123456789abc").replaceAll("\\", "/"),
        parentIdentity: "1:49:123", volume: null, owned: "1:50:124" };
    for (const details of [{ published }, { claim }, { discarded: facts }, { recoveryClaim: claim }, { staging: [staging] }]) {
        const settled = { ...record, ...details };
        delete settled.validationPending;
        fs.writeFileSync(file, JSON.stringify(settled));
        assert.deepEqual(readJournal(scratch.path), settled, "The record must be valid apart from pending validation.");
        fs.writeFileSync(file, JSON.stringify({ ...settled, validationPending: true }));
        assert.throws(() => readJournal(scratch.path), /Files from an earlier run at .* could not be checked/u);
    }
    fs.writeFileSync(file, JSON.stringify({ ...record, validationPending: false }));
    assert.throws(() => readJournal(scratch.path), /Files from an earlier run at .* could not be checked/u);
});

test("recovery records never accept a linked marker and a failed replacement leaves their bytes intact", (context) => {
    using scratch = fs.mkdtempDisposableSync(path.join(os.tmpdir(), "iftp-recovery-record-"));
    const directory = scratch.path;
    const file = path.join(directory, "retain");
    const alias = path.join(directory, "alias");
    const valid = fixture(directory);
    assert.throws(() => updateJournal(undefined, () => valid), /ownership/u);
    assert.throws(() => updateJournal(directory, () => valid), /Files from an earlier run at /u);
    writeNew(file, JSON.stringify(valid));
    fs.linkSync(file, alias);
    assert.throws(() => readJournal(directory), /Files from an earlier run at /u);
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
    const area = { directory: path.join(directory, ".ImageFilesToPDF-12345678-1234-1234-1234-123456789abc").replaceAll("\\", "/"), parentIdentity: "1:49:123", volume: null, owned: "" };
    updateJournal(directory, (record) => rememberStaging(record, area));
    updateJournal(directory, (record) => rememberStaging(record, { ...area, owned: "1:50:124" }));
    assert.deepEqual(readJournal(directory).staging, [{ ...area, owned: "1:50:124" }]);
});

test("an adopted unreadable record is replaced atomically by the current recovery shape", () => {
    using scratch = fs.mkdtempDisposableSync(path.join(os.tmpdir(), "iftp-recovery-record-"));
    const directory = scratch.path;
    const file = path.join(directory, "retain");
    const record = { ...fixture(directory), pages: null };
    fs.writeFileSync(file, '{"version":0}');
    assert.throws(() => replaceUnreadableJournal(undefined, "retain", record), /ownership/u);
    assert.throws(() => replaceUnreadableJournal(directory, "retain", { ...record, intended: "relative.pdf" }), /could not be checked/u);
    assert.equal(fs.readFileSync(file, "utf8"), '{"version":0}');
    replaceUnreadableJournal(directory, "retain", record);
    assert.deepEqual(readJournal(directory), record);
    assert.deepEqual(fs.readdirSync(directory), ["retain"]);
});

test("a recorded staging directory that was already removed needs no cleanup", async () => {
    using scratch = fs.mkdtempDisposableSync(path.join(os.tmpdir(), "iftp-recovery-record-"));
    const { operations } = destinationOperations(localFilesystem());
    const area = operations.stagingArea(path.join(fs.realpathSync.native(scratch.path), "output.pdf").replaceAll("\\", "/"));
    assert.deepEqual(await operations.recoverStaging(area), []);
});

test("unavailable staging observations report cleanup without concealing an unexpected fault", async (context) => {
    using scratch = fs.mkdtempDisposableSync(path.join(os.tmpdir(), "iftp-recovery-record-"));
    const { operations } = destinationOperations(localFilesystem());
    const area = operations.stagingArea(path.join(fs.realpathSync.native(scratch.path), "output.pdf").replaceAll("\\", "/"));
    const { lstatSync } = fs;
    let fault = Object.assign(new Error("Cannot read the staging entry."), { code: "EIO" });
    context.mock.method(fs, "lstatSync", (file, ...args) => {
        if (file === area.directory) { throw fault; }
        return lstatSync(file, ...args);
    });
    const [issue] = await operations.recoverStaging(area);
    assert.equal(issue.code, "cleanup");
    assert.equal(issue.message, "A staging entry could not be safely removed.");
    assert.deepEqual(issue.diagnostic, { path: area.directory, message: "Cannot read the staging entry." });
    fault = new TypeError("Invalid filesystem call.");
    await assert.rejects(() => operations.recoverStaging(area), fault);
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
        assert.equal(error.message, `An interrupted PDF at ${candidate} could not be checked. Run a conversion after the file is accessible to retry recovery.`);
        assert.deepEqual(error.diagnostic, { path: candidate, code: "EIO", message: fault.message });
        return true;
    });
    fault = new TypeError("Invalid candidate lookup.");
    assert.throws(() => publication.recoveryFacts(candidate), (error) => error === fault);
});

test("the same Mac destination path can refer to a different mounted volume", async () => {
    using scratch = fs.mkdtempDisposableSync(path.join(os.tmpdir(), "iftp-recovery-record-"));
    const base = fs.realpathSync.native(scratch.path).replaceAll("\\", "/");
    let volume = "original volume";
    const mac = { request(request) {
        assert.deepEqual(request, { type: "volumeIdentity", path: `${base}/` });
        return Promise.resolve({ uuid: volume, root: false });
    } };
    const { operations } = destinationOperations(localFilesystem(), mac);
    const area = operations.stagingArea(`${base}/out.pdf`);
    area.volume = await operations.stagingVolume(area);
    operations.openStaging(area);
    fs.writeFileSync(area.file, "untouched");
    const original = fs.lstatSync(area.file, { bigint: true });
    const recorded = { ...area, fileIdentity: `${original.dev}:${original.ino}:${original.birthtimeNs}` };
    volume = "different volume";
    const [issue] = await operations.recoverStaging(recorded);
    assert.equal(issue.code, "cleanup");
    assert.equal(fs.readFileSync(area.file, "utf8"), "untouched");
    volume = "original volume";
    const away = `${base}/original.pdf`;
    fs.renameSync(area.file, away);
    fs.writeFileSync(area.file, "replacement");
    assert.equal((await operations.recoverStaging(recorded))[0].code, "cleanup");
    assert.equal(fs.readFileSync(area.file, "utf8"), "replacement");
    fs.unlinkSync(area.file);
    fs.renameSync(away, area.file);
    assert.deepEqual(await operations.recoverStaging(recorded), []);
    assert.equal(fs.existsSync(area.directory), false);
});

test("absence is confirmed only within the originally observed staging parent", async () => {
    using scratch = fs.mkdtempDisposableSync(path.join(os.tmpdir(), "iftp-recovery-record-"));
    const base = fs.realpathSync.native(scratch.path).replaceAll("\\", "/");
    const parent = `${base}/destination`;
    fs.mkdirSync(parent);
    const { operations } = destinationOperations(localFilesystem());
    const area = operations.stagingArea(`${parent}/out.pdf`);
    operations.openStaging(area);
    fs.rmdirSync(area.directory);
    assert.deepEqual(await operations.recoverStaging(area), []);
    fs.renameSync(parent, `${base}/original`);
    fs.mkdirSync(parent);
    const [issue] = await operations.recoverStaging(area);
    assert.equal(issue.code, "cleanup");
    fs.rmdirSync(parent);
    fs.renameSync(`${base}/original`, parent);
    assert.deepEqual(await operations.recoverStaging(area), []);
});

test("Mac staging recovery keeps recorded files when a persistent identity is unavailable", async () => {
    using scratch = fs.mkdtempDisposableSync(path.join(os.tmpdir(), "iftp-recovery-record-"));
    const base = fs.realpathSync.native(scratch.path).replaceAll("\\", "/");
    const { operations } = destinationOperations(localFilesystem(), { request: () => Promise.resolve({ uuid: "original volume", root: false }) });
    const area = operations.stagingArea(`${base}/out.pdf`);
    area.volume = await operations.stagingVolume(area);
    operations.openStaging(area);
    fs.writeFileSync(area.file, "untouched");
    const staged = fs.lstatSync(area.file, { bigint: true });
    const known = { ...area, fileIdentity: `${staged.dev}:${staged.ino}:${staged.birthtimeNs}` };
    const withoutBirth = (key) => key.replace(/:[^:]+$/u, ":0");
    for (const [field, value] of Object.entries({
        parentIdentity: withoutBirth(known.parentIdentity), owned: withoutBirth(known.owned),
        fileIdentity: withoutBirth(known.fileIdentity), volume: null
    })) {
        assert.equal((await operations.recoverStaging({ ...known, [field]: value }))[0].code, "cleanup");
        assert.equal(fs.readFileSync(area.file, "utf8"), "untouched");
    }
    assert.deepEqual(await operations.recoverStaging(known), []);
});

test("a missing parent birth time requires explicit root evidence on the same volume", async (context) => {
    using scratch = fs.mkdtempDisposableSync(path.join(os.tmpdir(), "iftp-recovery-record-"));
    const base = fs.realpathSync.native(scratch.path).replaceAll("\\", "/");
    const { lstatSync } = fs;
    let birthtimeNs = 0n;
    context.mock.method(fs, "lstatSync", (file, ...args) => {
        const observed = lstatSync(file, ...args);
        return file === base ? Object.assign(observed, { birthtimeNs }) : observed;
    });
    let volume = { uuid: "original volume", root: true };
    const { operations } = destinationOperations(localFilesystem(), { request: () => Promise.resolve(volume) });
    const area = operations.stagingArea(`${base}/out.pdf`);
    area.volume = await operations.stagingVolume(area);
    assert.match(area.parentIdentity, /:0$/u);
    operations.openStaging(area);
    birthtimeNs = 37n;
    fs.writeFileSync(area.file, "untouched");
    const file = fs.lstatSync(area.file, { bigint: true });
    area.fileIdentity = `${file.dev}:${file.ino}:${file.birthtimeNs}`;
    for (const other of [{ ...area.volume, root: false }, { ...area.volume, uuid: "replacement volume" }]) {
        volume = other;
        assert.equal((await operations.recoverStaging(area))[0].code, "cleanup");
        assert.equal(fs.readFileSync(area.file, "utf8"), "untouched");
    }
    ({ volume } = area);
    const pending = { ...area, volume: { ...area.volume, root: false } };
    assert.equal((await operations.recoverStaging(pending))[0].code, "cleanup");
    assert.deepEqual(await operations.recoverStaging(area), []);
    assert.equal(fs.existsSync(area.directory), false);
});

test("recovery leaves an entry that appears after the staging-file lookup", async (context) => {
    using scratch = fs.mkdtempDisposableSync(path.join(os.tmpdir(), "iftp-recovery-record-"));
    const base = fs.realpathSync.native(scratch.path).replaceAll("\\", "/");
    const { operations } = destinationOperations(localFilesystem());
    const area = operations.stagingArea(`${base}/out.pdf`);
    operations.openStaging(area);
    const { lstatSync } = fs;
    context.mock.method(fs, "lstatSync", (file, ...args) => {
        const observed = lstatSync(file, ...args);
        if (file === area.file && !observed) { fs.writeFileSync(file, "late occupant"); }
        return observed;
    });
    const [issue] = await operations.recoverStaging(area);
    assert.equal(issue.code, "cleanup");
    assert.equal(fs.readFileSync(area.file, "utf8"), "late occupant");
});

test("staging recovery distinguishes an unavailable volume from an unexpected native rejection", async (context) => {
    using scratch = fs.mkdtempDisposableSync(path.join(os.tmpdir(), "iftp-recovery-record-"));
    const base = fs.realpathSync.native(scratch.path).replaceAll("\\", "/");
    const mac = { request: () => Promise.resolve(null) };
    const { operations } = destinationOperations(localFilesystem(), mac);
    const area = operations.stagingArea(`${base}/out.pdf`);
    area.volume = { uuid: "recorded", root: false };
    operations.openStaging(area);
    const [pending] = await operations.recoverStaging(area);
    assert.equal(pending.code, "cleanup");
    assert.ok(fs.existsSync(area.directory));
    const { lstatSync } = fs;
    context.mock.method(fs, "lstatSync", (file, ...args) => {
        // eslint-disable-next-line no-throw-literal -- A malformed native failure must stay visible.
        if (file === base) { throw null; }
        return lstatSync(file, ...args);
    });
    await assert.rejects(() => operations.recoverStaging(area), (error) => error === null);
});


test("journals retain valid copy facts without a birth time and refuse malformed JSON", () => {
    using scratch = fs.mkdtempDisposableSync(path.join(os.tmpdir(), "iftp-recovery-record-"));
    const directory = scratch.path;
    const file = path.join(directory, "retain");
    const valid = fixture(directory);
    const original = { identity: "1:2", size: 12, version: "123", entryIdentity: null };
    const published = { path: valid.intended, original, publicCopy: original, volumeUUID: null };
    fs.writeFileSync(file, JSON.stringify({ ...valid, published }));
    assert.deepEqual(readJournal(directory).published, published);
    fs.writeFileSync(file, "{");
    assert.throws(() => readJournal(directory), /Files from an earlier run at .* could not be checked/u);
});
