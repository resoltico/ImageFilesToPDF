"use strict";

/*
 * Publication and staging on the real filesystem. Stand-in platform helpers
 * move real files and report what the operating system would report.
 */

const assert = require("node:assert/strict");
const { Buffer } = require("node:buffer");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const { destinationOperations } = require("../../../src/engine/publication.js");
const { localFilesystem, pdfFacts } = require("../../../src/engine/filesystem.js");
const { windowsClaim } = require("../../../src/engine/platform/windows-claim.js");
const { darwinHelper } = require("../../../src/engine/platform/darwin.js");
const { message } = require("../../../src/core/messages.js");

const POSIX = process.platform !== "win32";
const isMessage = (id) => (error) => error.message === message(id);
function folder(context) {
    const made = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "iftp-publish-"))).replaceAll("\\", "/");
    context.after(() => { fs.chmodSync(made, 0o700); fs.rmSync(made, { recursive: true, force: true }); });
    return made;
}

function operations(helpers = {}) {
    const files = localFilesystem(null, null);
    return { files, ...destinationOperations(files, helpers.mac ?? null, helpers.windows ?? null) };
}

test("a file that cannot be looked at is a fault, and one that is not there is unknown", { skip: !POSIX || process.getuid?.() === 0 }, (context) => {
    const base = folder(context);
    const { publication } = operations();
    fs.writeFileSync(`${base}/file`, "");
    assert.deepEqual(publication.facts(`${base}/file/child`), { identity: "", size: -1 });
    assert.deepEqual(publication.facts(base), { identity: "", size: -1 }, "a folder is not a published file");
    fs.mkdirSync(`${base}/closed`);
    fs.chmodSync(`${base}/closed`, 0o000);
    try { assert.throws(() => publication.facts(`${base}/closed/a.pdf`), { code: "EACCES" }); }
    finally { fs.chmodSync(`${base}/closed`, 0o700); }
});

test("a link claim reports what the filesystem said, and what it did not do", (context) => {
    const base = folder(context);
    fs.writeFileSync(`${base}/staged.pdf`, "pdf");
    const { publication } = operations();
    const { linkSync, lstatSync } = fs;
    context.mock.method(fs, "linkSync", () => { throw Object.assign(new Error("exists"), { code: "EEXIST" }); });
    assert.equal(publication.link(`${base}/staged.pdf`, `${base}/absent.pdf`).state, "unknown", "EEXIST with nothing there");
    context.mock.method(fs, "linkSync", linkSync);
    const windows = { move: () => Promise.resolve({ ok: true, value: true }) };
    const { publication: onWindows } = operations({ windows });
    context.mock.method(fs, "linkSync", () => { throw Object.assign(new Error("invalid function"), { code: "EISDIR" }); });
    assert.equal(onWindows.link(`${base}/staged.pdf`, `${base}/new.pdf`).state, "unsupported", "no target: the volume cannot link");
    fs.writeFileSync(`${base}/other.pdf`, "other");
    assert.equal(onWindows.link(`${base}/staged.pdf`, `${base}/other.pdf`).state, "exists");
    assert.equal(onWindows.link(`${base}/gone.pdf`, `${base}/other.pdf`).state, "unknown", "a source with no identity");
    linkSync(`${base}/staged.pdf`, `${base}/same.pdf`);
    assert.equal(onWindows.link(`${base}/staged.pdf`, `${base}/same.pdf`).state, "unknown", "the target is the source itself");
    context.mock.method(fs, "lstatSync", (file, ...rest) => {
        if (String(file).endsWith("/broken.pdf")) { throw Object.assign(new Error("unreadable"), { code: "EIO" }); }
        const stat = lstatSync(file, ...rest);
        return file === `${base}/other.pdf` ? Object.assign(Object.create(Object.getPrototypeOf(stat)), stat, { ino: 0n }) : stat;
    });
    assert.equal(onWindows.link(`${base}/staged.pdf`, `${base}/broken.pdf`).state, "unknown");
    assert.equal(onWindows.link(`${base}/staged.pdf`, `${base}/other.pdf`).state, "unknown", "a target with no verified identity");
});

test("a real link collision remains uncertain when the target cannot be re-observed", { skip: !POSIX }, (context) => {
    const base = folder(context);
    const staged = `${base}/staged.pdf`;
    const occupied = `${base}/occupied.pdf`;
    const { publication } = operations();
    fs.writeFileSync(staged, "prepared");
    fs.writeFileSync(occupied, "occupied");
    assert.equal(publication.link(staged, occupied).state, "exists");
    const { lstatSync } = fs;
    context.mock.method(fs, "lstatSync", (file, ...args) => {
        if (file === occupied) { throw Object.assign(new Error("collision observation denied"), { code: "EACCES" }); }
        return lstatSync(file, ...args);
    });
    assert.equal(publication.link(staged, occupied).state, "unknown");
    assert.equal(fs.readFileSync(staged, "utf8"), "prepared");
    assert.equal(fs.readFileSync(occupied, "utf8"), "occupied");
});

test("a macOS exclusive rename is judged by what happened to the files, not only by its reply", async (context) => {
    const base = folder(context);
    const helper = (act) => ({ request: ({ from, to }) => Promise.resolve(act(from, to)) });
    const claim = (act) => operations({ mac: helper(act) }).publication.rename(`${base}/staged.pdf`, `${base}/out.pdf`);
    const stage = () => { fs.rmSync(`${base}/out.pdf`, { force: true }); fs.writeFileSync(`${base}/staged.pdf`, "pdf"); };
    stage();
    assert.equal((await claim((from, to) => { fs.renameSync(from, to); return { status: 0 }; })).state, "created");
    stage();
    assert.equal((await claim(() => ({ status: -1, errno: 45 }))).state, "unsupported");
    stage();
    assert.equal((await claim(() => ({ status: -1, errno: 99 }))).state, "unknown");
    stage();
    assert.equal((await claim(() => null)).state, "unknown");
    stage();
    assert.equal((await claim((from) => { fs.appendFileSync(from, "!"); return { status: 0 }; })).state, "unknown", "the source changed");
    stage();
    assert.equal((await claim((from, to) => { fs.writeFileSync(to, "someone else"); return { status: -1, errno: 17 }; })).state, "exists");
});

test("a failed macOS helper leaves publication unverified", async (context) => {
    const base = folder(context);
    const from = `${base}/staged.pdf`;
    const to = `${base}/occupied.pdf`;
    fs.writeFileSync(from, "staged");
    fs.writeFileSync(to, "previous");
    const refused = new Error("Helper connection closed.");
    const mac = { request(event) {
        assert.deepEqual(event, { type: "renameExclusive", from, to });
        return Promise.reject(refused);
    } };
    const { publication } = operations({ mac });
    assert.deepEqual(await publication.rename(from, to), { state: "unknown", diagnostic: { message: String(refused) } });
    assert.equal(fs.readFileSync(from, "utf8"), "staged");
    assert.equal(fs.readFileSync(to, "utf8"), "previous");
});

test("a real macOS rename collision is uncertain if the conflicting target disappears before readback", {
    skip: process.platform !== "darwin"
}, async (context) => {
    const base = folder(context);
    const from = `${base}/staged.pdf`;
    const to = `${base}/occupied.pdf`;
    const moved = `${base}/moved-by-owner.pdf`;
    fs.writeFileSync(from, "staged");
    fs.writeFileSync(to, "occupied");
    const native = darwinHelper();
    context.after(() => native.close());
    const stable = operations({ mac: native }).publication;
    assert.equal((await stable.rename(from, to)).state, "exists");
    assert.equal(fs.readFileSync(to, "utf8"), "occupied");

    let reply = null;
    const raced = operations({ mac: { async request(event) {
        reply = await native.request(event);
        fs.renameSync(to, moved);
        return reply;
    } } }).publication;
    assert.equal((await raced.rename(from, to)).state, "unknown");
    assert.deepEqual([reply.status, reply.errno], [-1, 17]);
    assert.equal(fs.readFileSync(from, "utf8"), "staged");
    assert.equal(fs.readFileSync(moved, "utf8"), "occupied");
    assert.equal(fs.existsSync(to), false);
});

test("a successful macOS rename cannot confirm publication through a replaced parent", {
    skip: process.platform !== "darwin"
}, async (context) => {
    const base = folder(context);
    const parent = `${base}/destination`;
    const moved = `${base}/previous-destination`;
    const from = `${base}/staged.pdf`;
    const to = `${parent}/saved.pdf`;
    fs.mkdirSync(parent);
    fs.writeFileSync(from, "staged PDF");
    const native = darwinHelper();
    context.after(() => native.close());
    const { publication } = operations({ mac: { async request(event) {
        const reply = await native.request(event);
        fs.renameSync(parent, moved);
        fs.mkdirSync(parent);
        fs.writeFileSync(to, "other owner's PDF");
        return reply;
    } } });
    const result = await publication.rename(from, to);
    assert.equal(result.diagnostic.status, 0);
    assert.equal(result.state, "unknown");
    assert.equal(fs.readFileSync(`${moved}/saved.pdf`, "utf8"), "staged PDF");
    assert.equal(fs.readFileSync(to, "utf8"), "other owner's PDF");
});

test("a published PDF must be the file expected, under one name only", (context) => {
    const base = folder(context);
    const { publication } = operations();
    fs.writeFileSync(`${base}/out.pdf`, "pdf");
    const expected = publication.facts(`${base}/out.pdf`);
    assert.equal(publication.actualPath(`${base}/out.pdf`, expected), `${base}/out.pdf`);
    assert.throws(() => publication.actualPath(`${base}/absent.pdf`, expected), isMessage("publishedPdfIdentityUnverified"));
    fs.writeFileSync(`${base}/other.pdf`, "pdf");
    assert.throws(() => publication.actualPath(`${base}/other.pdf`, expected), isMessage("publishedPdfIdentityUnverified"));
    assert.throws(() => publication.actualPath(`${base}/out.pdf`, { ...expected, size: 99 }), isMessage("publishedPdfIdentityUnverified"));
    const unicode = `${base}/\uFFFD.pdf`;
    fs.writeFileSync(unicode, "pdf");
    assert.equal(publication.actualPath(unicode, publication.facts(unicode)), unicode);
});

test("claim readback refuses a replaced parent even when the file's identity still matches", { skip: !POSIX }, (context) => {
    const base = folder(context);
    const parent = `${base}/destination`;
    const moved = `${base}/moved`;
    const staged = `${base}/staged.pdf`;
    const output = `${parent}/saved.pdf`;
    const { publication } = operations();
    fs.mkdirSync(parent);
    fs.writeFileSync(staged, "staged PDF");
    const expected = publication.facts(staged);
    assert.equal(publication.link(staged, output).state, "created");
    fs.renameSync(parent, moved);
    fs.mkdirSync(parent);
    fs.linkSync(staged, output);
    assert.deepEqual(publication.facts(output), expected);
    assert.throws(() => publication.actualPath(output, expected), isMessage("publishedPdfIdentityUnverified"));
    assert.equal(fs.readFileSync(output, "utf8"), "staged PDF");
    assert.equal(fs.readFileSync(`${moved}/saved.pdf`, "utf8"), "staged PDF");
});

test("an incomplete listing only confirms an exact published name", (context) => {
    const base = folder(context);
    const file = `${base}/\u00e9.pdf`;
    fs.writeFileSync(file, "pdf");
    const { publication } = operations();
    const expected = publication.facts(file);
    const { readdirSync } = fs;
    let observed = Buffer.from("e\u0301.pdf");
    context.mock.method(fs, "readdirSync", (directory, options) => {
        if (directory === `${base}/` && options?.encoding === "buffer") { return [observed, Buffer.from([255])]; }
        return readdirSync(directory, options);
    });
    assert.throws(() => publication.actualPath(file, expected), isMessage("publishedPdfNameAmbiguous"));
    assert.deepEqual(publication.facts(file), expected);
    observed = Buffer.from("\u00e9.pdf");
    assert.equal(publication.actualPath(file, expected), file);
});

test("a staging area that cannot be identified, or is lost, is reported for cleanup", (context) => {
    const base = folder(context);
    const { operations: staging } = operations();
    const area = staging.stagingArea(`${base}/out.pdf`);
    const { lstatSync } = fs;
    context.mock.method(fs, "lstatSync", (file, options) => {
        const stats = lstatSync(file, options);
        return String(file) === area.directory ? Object.assign(Object.create(Object.getPrototypeOf(stats)), stats, { ino: 0n }) : stats;
    });
    assert.throws(() => staging.openStaging(area), isMessage("stagingDirectoryUnverified"));
    context.mock.method(fs, "lstatSync", lstatSync);
    fs.rmdirSync(area.directory);
    const lost = staging.stagingArea(`${base}/out.pdf`);
    staging.openStaging(lost);
    // Moved aside, not removed, so the new folder cannot be given the old one's inode.
    fs.renameSync(lost.directory, `${lost.directory}.old`);
    fs.mkdirSync(lost.directory);
    assert.equal(staging.closeStaging(lost)[0].diagnostic.message, message("stagingDirectoryOwnershipLost"));
    fs.rmdirSync(lost.directory);
    assert.equal(staging.closeStaging(lost)[0].diagnostic.path, lost.directory, "a staging area that is gone");
});

test("staging cleanup refuses a replaced file even inside its owned directory", (context) => {
    const base = folder(context);
    const { operations: staging } = operations();
    const area = staging.stagingArea(`${base}/out.pdf`);
    staging.openStaging(area);
    fs.writeFileSync(area.file, "pdf");
    const originalStats = fs.lstatSync(area.file, { bigint: true });
    area.fileIdentity = `${originalStats.dev}:${originalStats.ino}:${originalStats.birthtimeNs}`;
    const original = `${base}/original.pdf`;
    fs.renameSync(area.file, original);
    fs.writeFileSync(area.file, "new");
    const issues = staging.closeStaging(area);
    assert.equal(issues.length, 1);
    assert.equal(issues[0].code, "cleanup");
    assert.deepEqual(issues[0].diagnostic, { path: area.directory, message: message("stagingFileOwnershipLost") });
    assert.equal(fs.readFileSync(area.file, "utf8"), "new");
    assert.equal(fs.readFileSync(original, "utf8"), "pdf");
});

test("staging cleanup removes an empty owned directory and refuses a regular file substituted for it", (context) => {
    const base = folder(context);
    const { operations: staging } = operations();
    const area = staging.stagingArea(`${base}/out.pdf`);
    staging.openStaging(area);
    assert.deepEqual(staging.closeStaging(area), []);
    assert.equal(fs.existsSync(area.directory), false);
    const replaced = staging.stagingArea(`${base}/out.pdf`);
    staging.openStaging(replaced);
    fs.renameSync(replaced.directory, `${replaced.directory}.old`);
    fs.writeFileSync(replaced.directory, "replacement");
    assert.equal(staging.closeStaging(replaced)[0].diagnostic.message, message("stagingDirectoryOwnershipLost"));
    assert.equal(fs.readFileSync(replaced.directory, "utf8"), "replacement");
});

function windowsBench(context) {
    const base = folder(context);
    const { files, publication } = operations();
    const claim = (move, directoryIdentity = files.directoryIdentity, facts = publication.facts) =>
        windowsClaim({ move }, directoryIdentity, facts, () => undefined)(`${base}/staged.pdf`, `${base}/out.pdf`);
    const stage = () => { fs.rmSync(`${base}/out.pdf`, { force: true }); fs.writeFileSync(`${base}/staged.pdf`, "pdf"); };
    return { base, files, claim, stage };
}

test("a Windows move is judged by its reply and by the files", async (context) => {
    const { base, claim, stage } = windowsBench(context);
    const moving = (reply) => (from, to) => { fs.renameSync(from, to); return Promise.resolve(reply); };
    stage();
    const created = await claim(moving({ ok: true, value: true }));
    assert.equal(created.state, "created");
    created.close();
    stage();
    assert.equal((await claim(() => Promise.resolve({ ok: false, code: 5 }))).state, "denied");
    stage();
    fs.writeFileSync(`${base}/out.pdf`, "taken");
    assert.equal((await claim(() => Promise.resolve({ ok: false, code: 183 }))).state, "exists");
    stage();
    assert.equal((await claim(() => Promise.resolve({ ok: false, code: 183 }))).state, "unknown", "exists, with nothing there");
    stage();
    assert.equal((await claim(() => Promise.resolve({ ok: false, code: 999 }))).state, "unknown");
    stage();
    assert.equal((await claim(() => Promise.resolve({ ok: true, value: true }))).state, "unknown", "a success that left the source in place");
    stage();
    assert.equal((await claim(moving({ ok: false, code: 5 }))).state, "unknown", "a refusal that changed the filesystem");
    stage();
    assert.equal((await claim(moving({ ok: true, value: false }))).state, "unknown", "a reply that does not confirm the move");
    stage();
    assert.equal((await claim((from, to) => { fs.renameSync(from, to); fs.appendFileSync(to, "!"); return Promise.resolve({ ok: true, value: true }); })).state, "unknown");
    stage();
    assert.equal((await claim(() => Promise.reject(new Error("helper failed")))).diagnostic.message, "helper failed");
});

test("a Windows claim keeps its failed close as independent uncertainty", async (context) => {
    const { claim, stage } = windowsBench(context);
    stage();
    const { closeSync } = fs;
    const close = context.mock.method(fs, "closeSync", (fd) => {
        closeSync(fd);
        throw new Error("Handle close failed.");
    });
    const refusal = { ok: false, code: 5 };
    const result = await claim(() => Promise.resolve(refusal));
    close.mock.restore();
    assert.deepEqual(result, { state: "unknown", diagnostic: {
        previous: { state: "denied", filesystem: "denied", diagnostic: refusal }, message: "Handle close failed."
    } });
});

test("Windows publication cannot confirm a move once the held file no longer matches", async (context) => {
    const base = folder(context);
    const from = `${base}/staged.pdf`;
    const to = `${base}/output.pdf`;
    fs.writeFileSync(from, "staged PDF");
    const { publication } = operations({ windows: { move(source, target) {
        fs.renameSync(source, target);
        return Promise.resolve({ ok: true, value: true });
    } } });
    const result = await publication.rename(from, to);
    assert.equal(result.state, "created");
    try {
        const { fstatSync } = fs;
        const held = context.mock.method(fs, "fstatSync", (fd, ...options) => {
            const stat = fstatSync(fd, ...options);
            return Object.assign(Object.create(Object.getPrototypeOf(stat)), stat, { size: stat.size + 1n });
        });
        assert.throws(() => publication.actualPath(to, result.claimed), isMessage("publishedPdfNameAmbiguous"));
        held.mock.restore();
        assert.equal(publication.actualPath(to, result.claimed), to);
        assert.equal(fs.readFileSync(to, "utf8"), "staged PDF");
    } finally { result.close(); }
});

test("a Windows move is not trusted when a folder or the source changes around it", async (context) => {
    const { base, files, claim, stage } = windowsBench(context);
    stage();
    let calls = 0;
    const shifting = (directory) => { calls += 1; return calls > 2 ? "changed" : files.directoryIdentity(directory); };
    assert.equal((await claim(() => Promise.resolve({ ok: false, code: 5 }), shifting)).state, "unknown", "a folder replaced during the move");
    stage();
    let seen = 0;
    const changing = (file) => { seen += 1; return seen > 1 ? { identity: "other", size: 3 } : pdfFacts(file); };
    assert.equal((await claim(() => Promise.resolve({ ok: true, value: true }), files.directoryIdentity, changing)).state, "unknown", "the source changed first");
    fs.mkdirSync(`${base}/directory.pdf`);
    const directoryClaim = await windowsClaim({ move: () => Promise.resolve({ ok: true }) }, files.directoryIdentity, () => ({ identity: "x", size: 0 }), () => undefined)(`${base}/directory.pdf`, `${base}/out.pdf`).catch((error) => ({ state: error.code }));
    assert.ok(["unknown", "EISDIR"].includes(directoryClaim.state));
});

test("failed readback after an exclusive macOS rename preserves the uncertain write", async (context) => {
    const base = folder(context);
    const from = `${base}/staged.pdf`;
    const to = `${base}/new.pdf`;
    fs.writeFileSync(from, "staged");
    const { lstatSync } = fs;
    let moved = false;
    context.mock.method(fs, "lstatSync", (file, ...options) => {
        if (moved && file === to) { throw Object.assign(new Error("Readback unavailable."), { code: "EIO" }); }
        return lstatSync(file, ...options);
    });
    const mac = { request() {
        fs.renameSync(from, to);
        moved = true;
        return Promise.resolve({ status: 0 });
    } };
    const { publication } = operations({ mac });
    assert.deepEqual(await publication.rename(from, to), { state: "unknown", diagnostic: { message: "Readback unavailable." } });
    assert.equal(fs.readFileSync(to, "utf8"), "staged");
    assert.equal(fs.existsSync(from), false);
});
