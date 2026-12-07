"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const { Buffer } = require("node:buffer");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const { claimVerification } = require("../../../src/engine/publication-verification.js");
const { localFilesystem, pdfFacts } = require("../../../src/engine/filesystem.js");

test("prefix settlement distinguishes absent, partial, complete and unrelated entries", async () => {
    using area = fs.mkdtempDisposableSync(path.join(os.tmpdir(), "iftp-prefix-"));
    const base = fs.realpathSync.native(area.path).replaceAll("\\", "/");
    const staged = `${base}/staged.pdf`;
    const final = `${base}/final.pdf`;
    const bytes = Buffer.from("%PDF-1.7\nverified bytes\n%%EOF\n");
    fs.writeFileSync(staged, bytes);
    const original = pdfFacts(staged);
    const { recordExclusiveClaim, settleExclusiveClaim } = claimVerification(localFilesystem(), null);
    const claim = await recordExclusiveClaim(final);
    assert.deepEqual(await settleExclusiveClaim(staged, original, claim), { state: "absent" });
    for (const prefix of [Buffer.alloc(0), bytes.subarray(0, 8)]) {
        fs.writeFileSync(final, prefix);
        assert.deepEqual(await settleExclusiveClaim(staged, original, claim), { state: "removed" });
        assert.equal(fs.existsSync(final), false);
    }
    for (const unrelated of [Buffer.from("unrelated"), Buffer.concat([bytes, Buffer.from("extra")])]) {
        fs.writeFileSync(final, unrelated);
        assert.deepEqual(await settleExclusiveClaim(staged, original, claim), { state: "unrelated" });
        assert.deepEqual(fs.readFileSync(final), unrelated);
        fs.unlinkSync(final);
    }
    fs.writeFileSync(final, bytes);
    const complete = await settleExclusiveClaim(staged, original, claim);
    assert.equal(complete.state, "complete");
    assert.equal(complete.claimed.size, bytes.length);
    assert.equal(complete.directory, localFilesystem().directoryIdentity(base));
});

test("prefix settlement preserves a different entry kind and a changed volume", async () => {
    using work = fs.mkdtempDisposableSync(path.join(os.tmpdir(), "iftp-prefix-"));
    const base = fs.realpathSync.native(work.path).replaceAll("\\", "/");
    const staged = `${base}/staged.pdf`;
    const final = `${base}/final.pdf`;
    fs.writeFileSync(staged, "%PDF-1.7\nfixture\n%%EOF\n");
    const original = pdfFacts(staged);
    let uuid = "original";
    const mac = { request: () => Promise.resolve(uuid ? { uuid, root: false } : null) };
    const { recordExclusiveClaim, settleExclusiveClaim } = claimVerification(localFilesystem(), mac);
    const claim = await recordExclusiveClaim(final);
    fs.mkdirSync(final);
    assert.deepEqual(await settleExclusiveClaim(staged, original, claim), { state: "unrelated" });
    fs.rmdirSync(final);
    fs.writeFileSync(final, fs.readFileSync(staged));
    const saved = await settleExclusiveClaim(staged, original, claim);
    assert.equal(saved.state, "complete");
    assert.equal(saved.volumeUUID, "original");
    uuid = "replacement";
    assert.deepEqual(await settleExclusiveClaim(staged, original, claim), { state: "unrelated" });
    uuid = null;
    assert.deepEqual(await settleExclusiveClaim(staged, original, claim), { state: "unrelated" });
    assert.equal(fs.existsSync(final), true);
});

test("recording refuses a parent replaced between observations", async () => {
    using work = fs.mkdtempDisposableSync(path.join(os.tmpdir(), "iftp-prefix-"));
    const base = fs.realpathSync.native(work.path).replaceAll("\\", "/");
    const files = localFilesystem();
    let reads = 0;
    const changed = { ...files, checked(directory) {
        const found = files.checked(directory);
        if (directory !== `${base}/`) { return found; }
        reads += 1;
        return reads === 2 ? { ...found, stats: Object.assign(Object.create(Object.getPrototypeOf(found.stats)), found.stats, { birthtimeNs: found.stats.birthtimeNs + 1n }) } : found;
    } };
    await assert.rejects(() => claimVerification(changed, null).recordExclusiveClaim(`${base}/final.pdf`), /destination directory changed/iu);
});

test("settlement refuses a replaced parent even when its filename matches", async () => {
    using work = fs.mkdtempDisposableSync(path.join(os.tmpdir(), "iftp-prefix-"));
    const base = fs.realpathSync.native(work.path).replaceAll("\\", "/");
    const parent = `${base}/destination`;
    fs.mkdirSync(parent);
    const staged = `${base}/staged.pdf`;
    const final = `${parent}/final.pdf`;
    fs.writeFileSync(staged, "%PDF-1.7\nfixture\n%%EOF\n");
    const verification = claimVerification(localFilesystem(), null);
    const claim = await verification.recordExclusiveClaim(final);
    fs.renameSync(parent, `${base}/original`);
    fs.mkdirSync(parent);
    fs.copyFileSync(staged, final);
    assert.deepEqual(await verification.settleExclusiveClaim(staged, pdfFacts(staged), claim), { state: "unrelated" });
    assert.equal(fs.existsSync(final), true);
});

test("settlement rechecks an entry after comparing its bytes", async (context) => {
    using work = fs.mkdtempDisposableSync(path.join(os.tmpdir(), "iftp-prefix-"));
    const base = fs.realpathSync.native(work.path).replaceAll("\\", "/");
    const staged = `${base}/staged.pdf`;
    const final = `${base}/final.pdf`;
    fs.writeFileSync(staged, "%PDF-1.7\nfixture\n%%EOF\n");
    fs.copyFileSync(staged, final);
    const verification = claimVerification(localFilesystem(), null);
    const claim = await verification.recordExclusiveClaim(final);
    const { lstatSync } = fs;
    let reads = 0;
    context.mock.method(fs, "lstatSync", (file, ...args) => {
        if (file === final) {
            reads += 1;
            if (reads === 5) { return null; }
        }
        return lstatSync(file, ...args);
    });
    assert.deepEqual(await verification.settleExclusiveClaim(staged, pdfFacts(staged), claim), { state: "absent" });
    assert.equal(reads, 5);
    assert.equal(fs.existsSync(final), true);
});

test("settlement refuses a parent changed during byte comparison", async () => {
    using work = fs.mkdtempDisposableSync(path.join(os.tmpdir(), "iftp-prefix-"));
    const base = fs.realpathSync.native(work.path).replaceAll("\\", "/");
    const staged = `${base}/staged.pdf`;
    const final = `${base}/final.pdf`;
    fs.writeFileSync(staged, "%PDF-1.7\nfixture\n%%EOF\n");
    fs.copyFileSync(staged, final);
    const files = localFilesystem();
    let settlement = false;
    let reads = 0;
    const checked = { ...files, checked(directory) {
        const found = files.checked(directory);
        if (!settlement || directory !== `${base}/`) { return found; }
        reads += 1;
        return reads === 3 ? { ...found, stats: Object.assign(Object.create(Object.getPrototypeOf(found.stats)), found.stats, { birthtimeNs: found.stats.birthtimeNs + 1n }) } : found;
    } };
    const verification = claimVerification(checked, null);
    const claim = await verification.recordExclusiveClaim(final);
    settlement = true;
    assert.deepEqual(await verification.settleExclusiveClaim(staged, pdfFacts(staged), claim), { state: "unrelated" });
    assert.equal(reads, 3);
    assert.equal(fs.existsSync(final), true);
});

test("a claim handle that is no longer a regular file cannot prove ownership", async (context) => {
    using work = fs.mkdtempDisposableSync(path.join(os.tmpdir(), "iftp-prefix-"));
    const base = fs.realpathSync.native(work.path).replaceAll("\\", "/");
    const staged = `${base}/staged.pdf`;
    const final = `${base}/final.pdf`;
    fs.writeFileSync(staged, "%PDF-1.7\nfixture\n%%EOF\n");
    fs.copyFileSync(staged, final);
    const verification = claimVerification(localFilesystem(), null);
    const claim = await verification.recordExclusiveClaim(final);
    const { open } = fs.promises;
    context.mock.method(fs.promises, "open", async (file, ...args) => {
        const handle = await open(file, ...args);
        if (file === final) { handle.stat = () => Promise.resolve({ isFile: () => false }); }
        return handle;
    });
    await assert.rejects(() => verification.settleExclusiveClaim(staged, pdfFacts(staged), claim), /published PDF identity could not be confirmed/iu);
    assert.equal(fs.existsSync(final), true);
});

test("a complete copy without a usable final inode stays unconfirmed", async (context) => {
    using work = fs.mkdtempDisposableSync(path.join(os.tmpdir(), "iftp-prefix-"));
    const base = fs.realpathSync.native(work.path).replaceAll("\\", "/");
    const staged = `${base}/staged.pdf`;
    const final = `${base}/final.pdf`;
    fs.writeFileSync(staged, "%PDF-1.7\nfixture\n%%EOF\n");
    fs.copyFileSync(staged, final);
    const verification = claimVerification(localFilesystem(), null);
    const claim = await verification.recordExclusiveClaim(final);
    const withoutInode = (stats) => Object.assign(Object.create(Object.getPrototypeOf(stats)), stats, { ino: 0n });
    const { lstatSync } = fs;
    context.mock.method(fs, "lstatSync", (file, ...args) => file === final ? withoutInode(lstatSync(file, ...args)) : lstatSync(file, ...args));
    const { open } = fs.promises;
    context.mock.method(fs.promises, "open", async (file, ...args) => {
        const handle = await open(file, ...args);
        if (file === final) {
            const stat = handle.stat.bind(handle);
            handle.stat = async (...options) => withoutInode(await stat(...options));
        }
        return handle;
    });
    await assert.rejects(() => verification.settleExclusiveClaim(staged, pdfFacts(staged), claim), /published PDF identity could not be confirmed/iu);
    assert.equal(fs.existsSync(final), true);
});

test("the final observation leaves changed occupants untouched", async (context) => {
    for (const change of ["kind", "version"]) {
        using work = fs.mkdtempDisposableSync(path.join(os.tmpdir(), "iftp-prefix-"));
        const base = fs.realpathSync.native(work.path).replaceAll("\\", "/");
        const staged = `${base}/staged.pdf`;
        const final = `${base}/final.pdf`;
        fs.writeFileSync(staged, "%PDF-1.7\nfixture\n%%EOF\n");
        fs.copyFileSync(staged, final);
        const verification = claimVerification(localFilesystem(), null);
        const claim = await verification.recordExclusiveClaim(final);
        const { lstatSync } = fs;
        let reads = 0;
        const mocked = context.mock.method(fs, "lstatSync", (file, ...args) => {
            const stats = lstatSync(file, ...args);
            if (file !== final) { return stats; }
            reads += 1;
            if (reads !== 5) { return stats; }
            const different = change === "kind" ? { isFile: () => false } : { mtimeNs: stats.mtimeNs + 1n };
            return Object.assign(Object.create(Object.getPrototypeOf(stats)), stats, different);
        });
        assert.deepEqual(await verification.settleExclusiveClaim(staged, pdfFacts(staged), claim), { state: "unrelated" });
        assert.equal(fs.existsSync(final), true);
        mocked.mock.restore();
    }
});

test("a changed claim between observation and read cannot match the old entry", async (context) => {
    using work = fs.mkdtempDisposableSync(path.join(os.tmpdir(), "iftp-prefix-"));
    const base = fs.realpathSync.native(work.path).replaceAll("\\", "/");
    const staged = `${base}/staged.pdf`;
    const final = `${base}/final.pdf`;
    fs.writeFileSync(staged, "%PDF-1.7\nfixture\n%%EOF\n");
    fs.copyFileSync(staged, final);
    const verification = claimVerification(localFilesystem(), null);
    const claim = await verification.recordExclusiveClaim(final);
    const { open } = fs.promises;
    let changed = false;
    context.mock.method(fs.promises, "open", async (file, ...args) => {
        const handle = await open(file, ...args);
        if (file === staged && !changed) {
            changed = true;
            fs.writeFileSync(final, "unrelated replacement");
        }
        return handle;
    });
    assert.deepEqual(await verification.settleExclusiveClaim(staged, pdfFacts(staged), claim), { state: "unrelated" });
    assert.equal(fs.readFileSync(final, "utf8"), "unrelated replacement");
});

test("a complete copy without birth time is saved without volume evidence", async (context) => {
    using work = fs.mkdtempDisposableSync(path.join(os.tmpdir(), "iftp-prefix-"));
    const base = fs.realpathSync.native(work.path).replaceAll("\\", "/");
    const staged = `${base}/staged.pdf`;
    const final = `${base}/final.pdf`;
    fs.writeFileSync(staged, "%PDF-1.7\nfixture\n%%EOF\n");
    fs.copyFileSync(staged, final);
    const verification = claimVerification(localFilesystem(), null);
    const claim = await verification.recordExclusiveClaim(final);
    const withoutBirth = (stats) => Object.assign(Object.create(Object.getPrototypeOf(stats)), stats, { birthtimeNs: 0n });
    const { lstatSync } = fs;
    context.mock.method(fs, "lstatSync", (file, ...args) => file === final ? withoutBirth(lstatSync(file, ...args)) : lstatSync(file, ...args));
    const { open } = fs.promises;
    context.mock.method(fs.promises, "open", async (file, ...args) => {
        const handle = await open(file, ...args);
        if (file === final) {
            const stat = handle.stat.bind(handle);
            handle.stat = async (...options) => withoutBirth(await stat(...options));
        }
        return handle;
    });
    const saved = await verification.settleExclusiveClaim(staged, pdfFacts(staged), claim);
    assert.equal(saved.state, "complete");
    assert.equal(saved.volumeUUID, null);
    assert.equal(saved.claimed.entryIdentity, null);
});

test("a missing claim handle observation cannot prove ownership", async (context) => {
    using work = fs.mkdtempDisposableSync(path.join(os.tmpdir(), "iftp-prefix-"));
    const base = fs.realpathSync.native(work.path).replaceAll("\\", "/");
    const staged = `${base}/staged.pdf`;
    const final = `${base}/final.pdf`;
    fs.writeFileSync(staged, "%PDF-1.7\nfixture\n%%EOF\n");
    fs.copyFileSync(staged, final);
    const verification = claimVerification(localFilesystem(), null);
    const claim = await verification.recordExclusiveClaim(final);
    const { open } = fs.promises;
    context.mock.method(fs.promises, "open", async (file, ...args) => {
        const handle = await open(file, ...args);
        if (file === final) { handle.stat = () => Promise.resolve(null); }
        return handle;
    });
    await assert.rejects(() => verification.settleExclusiveClaim(staged, pdfFacts(staged), claim), /published PDF identity could not be confirmed/iu);
});

test("a recorded parent without stable birth time cannot authorize settlement", async () => {
    using work = fs.mkdtempDisposableSync(path.join(os.tmpdir(), "iftp-prefix-"));
    const base = fs.realpathSync.native(work.path).replaceAll("\\", "/");
    const staged = `${base}/staged.pdf`;
    const final = `${base}/final.pdf`;
    fs.writeFileSync(staged, "%PDF-1.7\nfixture\n%%EOF\n");
    fs.copyFileSync(staged, final);
    const mac = { request: () => Promise.resolve({ uuid: "original", root: false }) };
    const verification = claimVerification(localFilesystem(), mac);
    const claim = await verification.recordExclusiveClaim(final);
    const unbound = { ...claim, parentIdentity: claim.parentIdentity.replace(/:[^:]+$/u, ":0") };
    assert.deepEqual(await verification.settleExclusiveClaim(staged, pdfFacts(staged), unbound), { state: "unrelated" });
    assert.equal(fs.existsSync(final), true);
});
