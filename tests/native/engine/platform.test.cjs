"use strict";

/*
 * Where the engine finds things on each platform: its tools, its workspace and
 * Downloads, local pathnames, and the Windows helper. Each case runs on the
 * platform its code is for.
 */

const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const { execFileSync } = require("node:child_process");
const { inspectModule } = require("../../unit/ports/inspect-module.cjs");
const { resolvedSource } = require("../../../src/engine/paths.js");
const { locations } = require("../../../src/engine/workspace-locations.js");
const { workspaceStore } = require("../../../src/engine/workspaces.js");
const { message } = require("../../../src/core/messages.js");
const { UserCanceled } = require("../../../src/core/errors.js");
const { localFilesystem } = require("../../../src/engine/filesystem.js");
const { checkTools } = require("../../../src/engine/tools.js");

const WINDOWS = process.platform === "win32";
const TOOLS = require.resolve("../../../src/engine/tools.js");
const { inheritedSearch, finderSearch, locate } = inspectModule(TOOLS, ["inheritedSearch", "finderSearch", "locate"]);

// Sets environment variables for one test, putting back what was there.
function environment(context, values) {
    const saved = Object.fromEntries(Object.keys(values).map((key) => [key, process.env[key]]));
    const put = (entries) => {
        for (const [key, value] of Object.entries(entries)) {
            if (value === undefined) { delete process.env[key]; } else { process.env[key] = value; }
        }
    };
    put(values);
    context.after(() => put(saved));
}

function folder(context) {
    const made = fs.mkdtempSync(path.join(os.tmpdir(), "iftp-platform-"));
    context.after(() => fs.rmSync(made, { recursive: true, force: true }));
    return fs.realpathSync(made);
}

test("with no search path at all, nothing is searched", async (context) => {
    const key = WINDOWS ? Object.keys(process.env).find((name) => name.toUpperCase() === "PATH") ?? "PATH" : "PATH";
    environment(context, { [key]: undefined, IMAGE_FILES_TO_PDF_VIPSHEADER: undefined });
    assert.deepEqual(inheritedSearch(), [""]);
    const commands = { checkpoint() { return undefined; }, request() { assert.fail("There is no tool to run."); } };
    await assert.rejects(checkTools(commands, undefined, "inspection"), (error) =>
        error.issues[0].code === "tool-missing" && error.issues[0].params.name === "vipsheader");
});

test("the Finder's search reads macOS path files, and skips what it cannot read", { skip: WINDOWS }, (context) => {
    const found = finderSearch();
    assert.ok(found.includes("/opt/homebrew/bin"), "the conventional directories follow the path files");
    const { lstatSync } = fs;
    context.mock.method(fs, "lstatSync", (file, ...rest) => (file === "/etc/paths" ? { isFile: () => false } : lstatSync(file, ...rest)));
    assert.ok(finderSearch().includes("/opt/homebrew/bin"));
});

test("a chosen tool is used as given, and one that is not a runnable file is named but not used", { skip: WINDOWS }, () => {
    const vips = execFileSync("sh", ["-c", "command -v vips"], { encoding: "utf8" }).trim();
    assert.deepEqual(locate("vips", [], { vips }), { file: vips, override: { path: vips } });
    assert.deepEqual(locate("vips", [], { vips: "/no/such/vips" }), { file: null, override: { path: "/no/such/vips" } });
});

test("a pathname given with a trailing slash keeps it, and the root stays the root", { skip: WINDOWS }, async (context) => {
    const made = folder(context);
    assert.equal((await resolvedSource(`${made}/`)).path, `${made}/`);
    assert.equal((await resolvedSource("/")).path, "/");
    const observed = [];
    assert.equal((await resolvedSource("/./", true, (directory) => {
        observed.push(directory);
        return { kind: "directory", identity: "root" };
    })).path, "/");
    assert.deepEqual(observed, ["/"]);
    const root = localFilesystem().checked("/");
    assert.equal(root.kind, "directory");
    assert.ok(root.identity);
    assert.deepEqual(root.prefixes, []);
});

test("real traversals refuse missing, non-directory and linked components before erasing them", { skip: WINDOWS }, async (context) => {
    const area = folder(context);
    fs.mkdirSync(path.join(area, "directory"));
    fs.writeFileSync(path.join(area, "ordinary"), "not a directory");
    fs.symlinkSync("directory", path.join(area, "linked"));
    const { tree } = localFilesystem();
    for (const [component, code] of [["missing", "not-a-path"], ["ordinary", "unexaminable"], ["linked", "link"]]) {
        const result = await resolvedSource(`${area}/${component}/../target.png`, true, tree.inspect);
        assert.equal(result.refusal.code, code);
    }
    const ambiguous = await resolvedSource(`${area}/file\ufffd.png`, false, tree.inspect);
    assert.equal(ambiguous.refusal.code, "ambiguous-path");
    assert.match(ambiguous.refusal.name, /file\\u\{fffd\}\.png/u);
    assert.equal((await resolvedSource(`${area}/directory/../target.png`, true, tree.inspect)).path, `${area}/target.png`);
});

test("macOS permits parent traversal through the verified system aliases", { skip: process.platform !== "darwin" }, async () => {
    const { tree } = localFilesystem();
    for (const alias of ["/tmp", "/var"]) {
        assert.equal(fs.realpathSync.native(alias), `/private${alias}`);
        assert.equal((await resolvedSource(`${alias}/../`, true, tree.inspect)).path, "/private/");
    }
});

test("the physical ancestors of a macOS system alias must still be directories", { skip: process.platform !== "darwin" }, (context) => {
    const { checkedPath } = require("../../../src/engine/path-observation.js");
    using directory = fs.mkdtempDisposableSync("/tmp/iftp-system-alias-");
    assert.equal(checkedPath(directory.path, true).kind, "directory");
    const { lstatSync } = fs;
    const changed = context.mock.method(fs, "lstatSync", (file, ...rest) =>
        file === "/private/tmp" ? lstatSync(__filename, ...rest) : lstatSync(file, ...rest));
    try { assert.equal(checkedPath(directory.path, true).kind, "unexaminable"); }
    finally { changed.mock.restore(); }
});

test("an access-denied real ancestor remains a refusal after a parent traversal", {
    skip: WINDOWS || process.getuid?.() === 0
}, async (context) => {
    const blocked = path.join(folder(context), "blocked");
    const nested = path.join(blocked, "nested");
    fs.mkdirSync(nested, { recursive: true });
    fs.chmodSync(blocked, 0o600);
    try {
        await assert.rejects(fs.promises.lstat(nested), { code: "EACCES" });
        const result = await resolvedSource(`${nested}/../target.png`, true, localFilesystem().tree.inspect);
        assert.equal(result.refusal.code, "unreadable");
    } finally { fs.chmodSync(blocked, 0o700); }
});

test("tool discovery rejects relative overrides, directories, non-executables and missing search paths", { skip: WINDOWS }, async (context) => {
    const commands = { checkpoint() { return undefined; }, request() { assert.fail("an invalid executable must never run"); } };
    const variable = "IMAGE_FILES_TO_PDF_VIPSHEADER";
    const area = folder(context);
    const blocked = path.join(area, "readable-but-not-executable");
    fs.writeFileSync(blocked, "fixture", { mode: 0o600 });
    assert.throws(() => fs.accessSync(blocked, fs.constants.X_OK), { code: "EACCES" });
    const subdirectory = path.join(area, "ordinary");
    const executable = path.join(area, "executable");
    fs.mkdirSync(subdirectory);
    fs.symlinkSync(subdirectory, path.join(area, "alias"));
    fs.symlinkSync(process.execPath, executable);
    fs.accessSync(executable, fs.constants.X_OK);
    for (const value of ["relative-vipsheader", area, blocked, `${area}/alias/../executable`]) {
        await assert.rejects(checkTools(commands, { vipsheader: value }, "inspection"), (error) =>
            error.issues[0].code === "chosen-executable-invalid" && error.issues[0].params.path === value);
    }
    environment(context, { [variable]: undefined, PATH: undefined });
    await assert.rejects(checkTools(commands, undefined, "inspection"), (error) =>
        error.issues[0].code === "tool-missing" && error.issues[0].params.name === "vipsheader");
});

test("Finder tool search skips unavailable system paths and preserves unexpected observations", {
    skip: WINDOWS
}, async (context) => {
    const executable = execFileSync("sh", ["-c", "command -v vipsheader"], { encoding: "utf8" }).trim();
    const commands = { checkpoint() { return undefined; }, request: () => ({ status: 0, stdout: "vips-8.16.1" }) };
    const chosen = { vipsheader: executable };
    const { readdirSync, lstatSync } = fs;
    const missing = context.mock.method(fs, "readdirSync", (target, ...args) => {
        if (target === "/etc/paths.d") { throw Object.assign(new Error("Missing fragments"), { code: "ENOENT" }); }
        return readdirSync(target, ...args);
    });
    const denied = context.mock.method(fs, "lstatSync", (target, ...args) => {
        if (target === "/etc/paths") { throw Object.assign(new Error("Denied path file"), { code: "EACCES" }); }
        return lstatSync(target, ...args);
    });
    assert.deepEqual(await checkTools(commands, chosen, "inspection"), chosen);
    missing.mock.restore();
    denied.mock.restore();
    const directory = folder(context);
    const nonFile = context.mock.method(fs, "lstatSync", (target, ...args) =>
        lstatSync(target === "/etc/paths" ? directory : target, ...args));
    assert.deepEqual(await checkTools(commands, chosen, "inspection"), chosen);
    nonFile.mock.restore();
    for (const [method, target, original, failure] of [
        ["readdirSync", "/etc/paths.d", readdirSync, new TypeError("Directory observer failed")],
        ["lstatSync", "/etc/paths", lstatSync, new UserCanceled()]
    ]) {
        const observer = context.mock.method(fs, method, (file, ...args) => {
            if (file === target) { throw failure; }
            return original(file, ...args);
        });
        assert.throws(() => checkTools(commands, chosen, "inspection"), (error) => error === failure);
        observer.mock.restore();
    }
});

test("executable observation propagates cancellation without starting the tool", { skip: WINDOWS }, async (context) => {
    const executable = execFileSync("sh", ["-c", "command -v vipsheader"], { encoding: "utf8" }).trim();
    const stop = new UserCanceled();
    const { statSync } = fs;
    context.mock.method(fs, "statSync", (file, ...args) => {
        if (file === executable) { throw stop; }
        return statSync(file, ...args);
    });
    const commands = { checkpoint() { return undefined; }, request() { assert.fail("A canceled observation must not start a tool."); } };
    await assert.rejects(checkTools(commands, { vipsheader: executable }, "inspection"), (error) => error === stop);
});

test("a Windows pathname that is reserved, or not on a drive, is refused", { skip: !WINDOWS }, async (context) => {
    assert.equal((await resolvedSource("C:\\folder\\con")).refusal.code, "not-a-path");
    // A relative name resolved inside a network folder is not on a local drive.
    context.mock.method(process, "cwd", () => "\\\\server\\share\\folder");
    assert.equal((await resolvedSource("photo.png")).refusal.code, "not-a-path");
    assert.ok((await resolvedSource("C:\\folder\\")).path.endsWith("/"));
});

test("Downloads that cannot be found is no Downloads, and anything else that fails is a fault", async (context) => {
    if (process.platform === "linux") {
        // A Downloads folder Linux names, so there is one to look at.
        const configured = folder(context);
        fs.writeFileSync(path.join(configured, "user-dirs.dirs"), `XDG_DOWNLOAD_DIR="${configured}"\n`);
        environment(context, { XDG_CONFIG_HOME: configured });
    }
    const checked = (code) => ({ checked() { throw Object.assign(new Error(code), { code }); } });
    const helper = (downloads) => (WINDOWS ? { downloads: () => Promise.resolve(downloads) } : undefined);
    assert.equal(await locations({ checked: () => ({ kind: "file" }) }, helper("C:\\Users\\x\\Downloads")).downloads(), null);
    if (WINDOWS) {
        assert.equal(await (locations(checked("ENOENT"), helper("C:\\Users\\x\\Downloads"))).downloads(), null);
        assert.equal(await (locations(checked("ENOENT"), helper(null))).downloads(), null, "a helper that knows no Downloads");
        await assert.rejects(locations(checked("EACCES"), helper("C:\\Users\\x\\Downloads")).downloads(), /EACCES/u);
    } else {
        assert.equal(await (locations(checked("ENOTDIR"))).downloads(), null);
        await assert.rejects(locations(checked("EACCES")).downloads(), /EACCES/u);
    }
});

test("on Linux, a configuration that is not a folder is no Downloads, and one that cannot be read is a fault", { skip: process.platform !== "linux" }, (context) => {
    const { linuxDownloads } = require("../../../src/engine/platform/linux.js");
    const made = folder(context);
    fs.writeFileSync(path.join(made, "file"), "");
    environment(context, { XDG_CONFIG_HOME: path.join(made, "file") });
    assert.equal(linuxDownloads(made), null);
    const { readFileSync } = fs;
    context.mock.method(fs, "readFileSync", (file, ...rest) => {
        if (String(file).endsWith("user-dirs.dirs")) { throw Object.assign(new Error("denied"), { code: "EACCES" }); }
        return readFileSync(file, ...rest);
    });
    assert.throws(() => linuxDownloads(made), { code: "EACCES" });
});

test("on Windows, the workspace needs a drive-absolute LOCALAPPDATA", { skip: !WINDOWS }, (context) => {
    for (const value of ["relative", undefined]) {
        environment(context, { LOCALAPPDATA: value });
        assert.throws(() => locations({ checked: () => ({ kind: "directory" }) }, { downloads: () => Promise.resolve(null) }),
            (error) => error.message === message("workspaceLocalAppDataUnavailable"), String(value));
    }
});

test("on Windows, the helper needs the system folder, and a fact it cannot give is refused", { skip: !WINDOWS }, async (context) => {
    const { windowsNative } = require("../../../src/engine/platform/win32.js");
    const running = { stopped: () => false };
    environment(context, { SystemRoot: "relative" });
    assert.throws(() => windowsNative(running), (error) => error.message === message("windowsSystemDirectoryUnavailable"));
    environment(context, { SystemRoot: process.env.windir });
    const native = windowsNative(running);
    await assert.rejects(native.entries(path.join(folder(context), "missing")),
        (error) => error.message === message("windowsPlatformFactUnavailable", { type: "entries" }));
    await native.close();
    await assert.rejects(native.downloads(), "a helper that has ended answers nothing");
    // A helper that fails once Stop was asked is the stop, not a fault.
    const stopping = windowsNative({ stopped: () => true });
    await stopping.entries(folder(context));
    await stopping.close();
    await assert.rejects(stopping.downloads(), { name: "UserCanceled" });
    await assert.rejects(stopping.move("C:/staged.pdf", "C:/output.pdf"), (error) =>
        !(error instanceof UserCanceled), "a move failure must remain observable after Stop");
});

test("the Windows helper cannot start without SystemRoot", (context) => {
    const { windowsNative } = require("../../../src/engine/platform/win32.js");
    environment(context, { SystemRoot: undefined });
    assert.throws(() => windowsNative({ stopped: () => false }),
        (error) => error.message === message("windowsSystemDirectoryUnavailable"));
});

test("traversal observation distinguishes missing and denied paths from faults and Stop", async (context) => {
    const { resolvedPath } = require("../../../src/engine/paths.js");
    const made = folder(context).replaceAll("\\", "/");
    const input = `${made}/./sample.png`;
    for (const [kind, problem, code] of [["missing", "missing", "not-a-path"], ["unreadable", "unreadable", "unreadable"],
        ["link", "link", "link"], ["file", "unexaminable", "unexaminable"], ["directory", "unexaminable", "unexaminable"]]) {
        const inspect = () => ({ kind });
        assert.equal((await resolvedSource(input, true, inspect)).refusal.code, code);
        await assert.rejects(() => resolvedPath(input, true, inspect), { problem });
    }
    for (const fault of [new TypeError("broken observation"), new UserCanceled()]) {
        const inspect = () => { throw fault; };
        for (const resolve of [resolvedSource, resolvedPath]) {
            await assert.rejects(() => resolve(input, true, inspect), (error) => error === fault);
        }
    }
});

test("a workspace cannot be made below a root that disappears", async (context) => {
    const made = folder(context);
    environment(context, { HOME: made, XDG_STATE_HOME: path.join(made, "state") });
    const real = localFilesystem(null, null);
    const root = WINDOWS ? "C:/" : "/";
    if (WINDOWS) { environment(context, { LOCALAPPDATA: `${root}state` }); }
    const files = { checked(candidate) {
        if (candidate.startsWith(root)) { throw Object.assign(new Error("volume went away"), { code: "ENOENT" }); }
        return real.checked(candidate);
    } };
    const windows = WINDOWS ? { local: () => Promise.resolve(true) } : null;
    await assert.rejects(workspaceStore(files, null, windows), { message: message("workspaceParentUnverified") });
});

test("a workspace preserves conflicting parent and root files", { skip: WINDOWS }, async (context) => {
    const made = folder(context);
    environment(context, { HOME: made, XDG_STATE_HOME: path.join(made, "state") });
    const { root } = locations(localFilesystem(null, null), null);
    const parent = path.dirname(root);
    fs.mkdirSync(path.dirname(parent), { recursive: true });
    fs.writeFileSync(parent, "parent file");
    await assert.rejects(workspaceStore(localFilesystem(null, null), null, null), { message: message("workspaceParentUnverified") });
    assert.equal(fs.readFileSync(parent, "utf8"), "parent file");
    fs.unlinkSync(parent);
    fs.mkdirSync(parent);
    fs.writeFileSync(root, "root file");
    await assert.rejects(workspaceStore(localFilesystem(null, null), null, null), { message: message("workspaceStorageUnverified") });
    assert.equal(fs.readFileSync(root, "utf8"), "root file");
});

test("a denied parent inspection is reported, and a private-looking root with a different owner is refused", {
    skip: WINDOWS
}, async (context) => {
    const made = folder(context);
    environment(context, { HOME: made, XDG_STATE_HOME: path.join(made, "state") });
    const files = localFilesystem(null, null);
    const { root } = locations(files, null);
    const parent = `${path.dirname(root)}/`;
    const denied = Object.assign(new Error("denied parent inspection"), { code: "EACCES" });
    await assert.rejects(workspaceStore({ checked: (file) => {
        if (file === parent) { throw denied; }
        return files.checked(file);
    } }, null, null), (error) => error === denied);

    await assert.rejects(workspaceStore({ checked: (file) => {
        const observation = files.checked(file);
        return file === root ? { ...observation, stats: { ...observation.stats, uid: BigInt(process.getuid()) + 1n } } : observation;
    } }, null, null), { message: message("workspaceStorageNotPrivate") });
});
