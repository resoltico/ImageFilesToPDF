"use strict";

/*
 * A whole conversion run in this process, on the real filesystem with the
 * real tools. Faults are injected only where a real run cannot be made to fail
 * on cue: a tool that writes an empty page, a helper that fails to close.
 */

const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const { execFileSync } = require("node:child_process");
const { inspectModule } = require("../../unit/ports/inspect-module.cjs");
const { commandSession } = require("../../../src/engine/processes.js");
const { DEFAULT_SETTINGS } = require("../../../src/core/settings.js");
const { message } = require("../../../src/core/messages.js");

const CONVERT = require.resolve("../../../src/engine/convert.js");

function workArea(context) {
    const folder = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "iftp-convert-")));
    context.after(() => { fs.chmodSync(folder, 0o700); fs.rmSync(folder, { recursive: true, force: true }); });
    const image = path.join(folder, "photo.png");
    execFileSync("vips", ["black", image, "16", "12", "--bands", "3"], { stdio: "pipe" });
    return { folder, image };
}

async function converted(image, { convert = require("../../../src/engine/convert.js").convert, ...request } = {}) {
    const commands = commandSession();
    try { return await convert({ inputItems: [image], settings: DEFAULT_SETTINGS, ...request }, commands); }
    finally { commands.close(); }
}

test("a page a tool leaves empty fails the document in the catalog's words", async (context) => {
    const { image } = workArea(context);
    const { lstatSync } = fs;
    context.mock.method(fs, "lstatSync", (file, ...rest) => {
        const stats = lstatSync(file, ...rest);
        return /-page\.(?:png|jpg)$/u.test(String(file)) ? Object.assign(Object.create(Object.getPrototypeOf(stats)), stats, { size: 0n }) : stats;
    });
    const receipt = await converted(image);
    assert.equal(receipt.documents[0].state, "failed");
    assert.ok(receipt.documents[0].issues.some((issue) => issue.diagnostic?.message.includes(message("artifactPreparedImage"))), JSON.stringify(receipt.documents[0].issues));
});

test("a PDF that can be saved neither beside its image nor in Downloads is kept and its place named", { skip: process.platform === "win32" || process.getuid?.() === 0 }, async (context) => {
    const { folder, image } = workArea(context);
    const home = fs.mkdtempSync(path.join(os.tmpdir(), "iftp-home-"));
    context.after(() => fs.rmSync(home, { recursive: true, force: true }));
    const saved = process.env.HOME;
    process.env.HOME = home;
    context.after(() => { process.env.HOME = saved; });
    fs.chmodSync(folder, 0o500);
    const receipt = await converted(image);
    const [document] = receipt.documents;
    assert.notEqual(document.state, "saved", JSON.stringify(document));
    assert.ok(receipt.issues.length + document.issues.length > 0);
});

test("cleaning up what cannot be removed, or while a tool may still write, is reported and not forced", async (context) => {
    const { folder } = workArea(context);
    const { configure } = inspectModule(CONVERT, ["configure"]);
    const commands = commandSession();
    const ports = configure(commands);
    try {
        const removal = ports.operations.removeFile(folder);
        assert.equal(removal.state, "failed");
        assert.equal(removal.issue.diagnostic.path, folder);
        const storage = await ports.openStorage();
        const workspace = await storage.create();
        fs.writeFileSync(path.join(workspace, "command-in-flight"), "");
        const owned = path.join(workspace, "page.png");
        fs.writeFileSync(owned, "work in progress");
        const guarded = ports.operations.removeFile(owned);
        assert.equal(guarded.issue.message, message("workspaceWriterMayBeActive"));
        assert.equal(fs.readFileSync(owned, "utf8"), "work in progress");
        fs.rmSync(path.join(workspace, "command-in-flight"));
        await storage.removeWorkspace(workspace);
    } finally {
        await ports.close();
        commands.close();
    }
});

test("conversion retains the capture when its writer cannot settle", async (context) => {
    const { folder, image } = workArea(context);
    const home = path.join(folder, "home");
    fs.mkdirSync(home);
    const previous = Object.fromEntries(["HOME", "XDG_STATE_HOME", "LOCALAPPDATA"].map((key) => [key, process.env[key]]));
    Object.assign(process.env, { HOME: home, XDG_STATE_HOME: home, LOCALAPPDATA: home });
    context.after(() => {
        for (const [key, value] of Object.entries(previous)) {
            if (value === undefined) { delete process.env[key]; } else { process.env[key] = value; }
        }
    });
    const { unlinkSync } = fs;
    context.mock.method(fs, "unlinkSync", (file) => {
        if (path.basename(file) === "command-in-flight") {
            throw Object.assign(new Error("Cannot settle the native writer marker."), { code: "EIO" });
        }
        return unlinkSync(file);
    });
    const receipt = await converted(image, { settings: { ...DEFAULT_SETTINGS, mode: "separate" } });
    assert.equal(receipt.documents[0].state, "failed");
    assert.equal(receipt.documents[0].issues[0].message, "Cannot settle the native writer marker.");
    assert.equal(fs.existsSync(path.join(folder, "photo.pdf")), false);
    const cleanup = receipt.diagnostics.filter(({ kind }) => kind === "workspace-cleanup");
    assert.equal(cleanup.length, 1, JSON.stringify(receipt));
    const protectedCapture = cleanup[0].problems.find(({ path: file, message: cause }) =>
        cause === message("workspaceWriterMayBeActive") && /[/\\]input-0$/u.test(file));
    assert.ok(protectedCapture, JSON.stringify(receipt));
    const capture = protectedCapture.path;
    assert.ok(fs.existsSync(path.join(path.dirname(capture), "command-in-flight")));
    assert.deepEqual(fs.readFileSync(capture), fs.readFileSync(image));
});

test("a platform helper that fails to close turns a finished run into a reported fault", { skip: process.platform !== "darwin" }, async (context) => {
    const { image } = workArea(context);
    const darwin = require("../../../src/engine/platform/darwin.js");
    const { darwinHelper } = darwin;
    context.mock.method(darwin, "darwinHelper", () => {
        const helper = darwinHelper();
        return { ...helper, close: async () => { await helper.close(); throw new Error("Injected: the helper did not close."); } };
    });
    delete require.cache[CONVERT];
    const fresh = require("../../../src/engine/convert.js");
    context.after(() => { delete require.cache[CONVERT]; });
    const receipt = await converted(image, { convert: fresh.convert });
    assert.ok(receipt.issues.some((issue) => /did not close/u.test(issue.diagnostic?.message ?? issue.message)), JSON.stringify(receipt.issues));
});

test("a write-time collision numbers the generated PDF and preserves later separate work", async (context) => {
    const { folder, image } = workArea(context);
    const targetDirectory = path.join(folder, "output");
    const first = path.join(targetDirectory, "photo.pdf");
    const later = path.join(folder, "second.png");
    fs.copyFileSync(image, later);
    fs.mkdirSync(targetDirectory);
    const { linkSync } = fs;
    let injected = false;
    context.mock.method(fs, "linkSync", (from, to) => {
        if (!injected && path.normalize(to) === first) {
            injected = true;
            fs.writeFileSync(first, "another writer", { flag: "wx" });
        }
        return linkSync(from, to);
    });
    const receipt = await converted(image, { inputItems: [image, later], order: "given",
        settings: { ...DEFAULT_SETTINGS, mode: "separate" }, destination: { kind: "directory", path: targetDirectory } });
    assert.ok(injected, "the competing entry appears during the native write");
    const [collision, saved] = receipt.documents;
    assert.equal(collision.state, "saved");
    assert.equal(path.basename(collision.output), "photo 2.pdf");
    assert.equal(path.normalize(collision.target.path), first);
    assert.equal(collision.recovery, undefined);
    assert.equal(saved.state, "saved");
    assert.equal(fs.readFileSync(first, "utf8"), "another writer");
    assert.deepEqual(fs.readdirSync(targetDirectory).sort(), ["photo 2.pdf", "photo.pdf", "second.pdf"]);
    execFileSync("qpdf", ["--check", saved.output], { stdio: "pipe" });
});

function isolatedDownloads(context, folder) {
    const home = path.join(folder, "home");
    const downloads = path.join(home, "Downloads");
    fs.mkdirSync(downloads, { recursive: true });
    const config = path.join(home, ".config");
    fs.mkdirSync(config);
    fs.writeFileSync(path.join(config, "user-dirs.dirs"), 'XDG_DOWNLOAD_DIR="$HOME/Downloads"\n');
    const { env } = process;
    const previous = { HOME: env.HOME, XDG_CONFIG_HOME: env.XDG_CONFIG_HOME };
    Object.assign(env, { HOME: home, XDG_CONFIG_HOME: config });
    context.after(() => {
        for (const [key, value] of Object.entries(previous)) {
            if (value === undefined) { delete env[key]; }
            else { env[key] = value; }
        }
    });
    return downloads;
}

test("a late exact publish refusal recovers the verified PDF to Downloads under the intended name", { skip: process.platform === "win32" }, async (context) => {
    const { folder, image } = workArea(context);
    const intended = path.join(folder, "denied.pdf");
    const downloads = isolatedDownloads(context, folder);
    const mask = process.umask(0o022);
    context.after(() => { process.umask(mask); });
    const { linkSync } = fs;
    context.mock.method(fs, "linkSync", (from, to) => {
        if (path.normalize(to) === intended) { throw Object.assign(new Error("injected denial"), { code: "EACCES" }); }
        return linkSync(from, to);
    });
    const receipt = await converted(image, { destination: { kind: "file", path: intended } });
    const [document] = receipt.documents;
    assert.equal(document.state, "recovered");
    assert.equal(path.normalize(document.target.path), intended);
    assert.equal(document.recovery, path.join(downloads, "denied.pdf"));
    // eslint-disable-next-line no-bitwise -- Inspect the deliverable's POSIX mode bits.
    assert.equal(fs.statSync(document.recovery).mode & 0o777, 0o644);
    assert.ok(!fs.existsSync(intended));
    execFileSync("qpdf", ["--check", document.recovery], { stdio: "pipe" });
});

const exactName = `${"a".repeat(251)}.pdf`;
const longRecoveryCases = [
    { label: "a free at-limit basename", name: exactName, expected: exactName },
    { label: "an occupied at-limit basename", name: exactName, expected: `${"a".repeat(249)} 2.pdf` },
    { label: "an occupied multibyte boundary", name: `${"b".repeat(248)}e\u0301.pdf`, expected: `${"b".repeat(248)} 2.pdf` }
];

for (const { label, name, expected } of longRecoveryCases) {
    test(`a late exact collision recovers to Downloads with ${label}`, { skip: process.platform === "win32" }, async (context) => {
        const { folder, image } = workArea(context);
        const downloads = isolatedDownloads(context, folder);
        const intended = path.join(folder, name);
        const downloadsName = path.join(downloads, name);
        const recovery = path.join(downloads, expected);
        if (name !== expected) { fs.writeFileSync(downloadsName, "existing Downloads file"); }
        const { linkSync } = fs;
        context.mock.method(fs, "linkSync", (from, to) => {
            if (path.normalize(to) === intended) { fs.writeFileSync(intended, "late competing file", { flag: "wx" }); }
            return linkSync(from, to);
        });
        const receipt = await converted(image, { destination: { kind: "file", path: intended } });
        const [document] = receipt.documents;
        assert.equal(fs.readFileSync(intended, "utf8"), "late competing file");
        if (name !== expected) { assert.equal(fs.readFileSync(downloadsName, "utf8"), "existing Downloads file"); }
        assert.equal(document.state, "recovered");
        assert.equal(path.normalize(document.target.path), intended);
        assert.equal(document.recovery, recovery, JSON.stringify(document.issues));
        assert.deepEqual(document.issues.map(({ code, stage }) => [code, stage]), [["output-exists", "publication"]]);
        execFileSync("qpdf", ["--check", recovery], { stdio: "pipe" });
        assert.equal(execFileSync("qpdf", ["--show-npages", recovery], { encoding: "utf8" }).trim(), "1");
    });
}
