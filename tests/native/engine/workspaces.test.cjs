"use strict";

/*
 * The private workspace store on the real filesystem: its root, the workspaces
 * of this and other processes, using a temporary home and state directory.
 */

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const { inspectModule } = require("../../unit/ports/inspect-module.cjs");
const { workspaceStore } = require("../../../src/engine/workspaces.js");
const { locations } = require("../../../src/engine/workspace-locations.js");
const { localFilesystem } = require("../../../src/engine/filesystem.js");
const { commandSession } = require("../../../src/engine/processes.js");
const { UserCanceled } = require("../../../src/core/errors.js");
const { message } = require("../../../src/core/messages.js");
const { setupRefusal } = require("../../integration/lib/setup-refusal.cjs");
const { home, store, endedPid, nativeHelper } = require("../../integration/lib/workspace-store-fixture.cjs");

const WORKSPACES = require.resolve("../../../src/engine/workspaces.js");
const { processStart, createParent } = inspectModule(WORKSPACES, ["processStart", "createParent"]);
const POSIX = process.platform !== "win32";
const UNPRIVILEGED = POSIX && process.getuid?.() !== 0;
const isMessage = (id) => (error) => error.message === message(id);
function rootOf(workspace) { return path.dirname(workspace).replaceAll("\\", "/"); }

test("a workspace is made private, owned, released, and its guard kept only when a command failed", async (context) => {
    const base = home(context);
    const workspaces = await store(context);
    assert.equal(workspaces.canReleaseFiles(), true);
    assert.deepEqual(await workspaces.reclaim(), []);
    assert.equal(workspaces.removeWorkspace(base).issue.diagnostic.message, message("workspaceOwnershipUnknown"));
    assert.equal(fs.statSync(base).isDirectory(), true);
    await assert.rejects(() => workspaces.command([], () => assert.fail("A writer has no owned workspace.")),
        isMessage("workspaceOwnershipUnknown"));
    const directory = await workspaces.create();
    assert.ok(JSON.parse(fs.readFileSync(`${directory}/owner.json`, "utf8")).started);
    assert.equal(await workspaces.command(["x"], () => Promise.resolve("ran")), "ran");
    assert.equal(fs.existsSync(`${directory}/command-in-flight`), false);
    assert.equal(await workspaces.command([], () => undefined), undefined);
    assert.equal(fs.existsSync(`${directory}/command-in-flight`), false);
    await assert.rejects(workspaces.command(["x"], () => Promise.reject(Object.assign(new Error("tool crashed"), { settlement: "uncertain" }))), /tool crashed/u);
    assert.equal(fs.existsSync(`${directory}/command-in-flight`), true, "an unsettled command keeps the guard");
    assert.equal(workspaces.canReleaseFiles(), false);
    const unsafe = workspaces.removeWorkspace(directory);
    assert.equal(unsafe.issue.diagnostic.message, message("workspaceUnsafeRemoval"));
    assert.equal(workspaces.removeWorkspace(`${directory}-other`).issue.diagnostic.message, message("workspaceOwnershipUnknown"));
    fs.rmSync(`${directory}/command-in-flight`);
    fs.writeFileSync(`${directory}/retain`, "");
    assert.equal(workspaces.removeWorkspace(directory).state, "failed");
    fs.rmSync(`${directory}/retain`);
    assert.equal(workspaces.removeWorkspace(directory).state, "removed");
});

test("replacing an unreadable journal requires an adopted marker", async (context) => {
    home(context);
    const workspaces = await store(context);
    assert.throws(() => workspaces.replaceJournal("retain", {}), isMessage("workspaceOwnershipUnknown"));
    const directory = await workspaces.create();
    assert.throws(() => workspaces.replaceJournal("retain", {}), isMessage("workspaceOwnershipUnknown"));
    assert.equal(workspaces.removeWorkspace(directory).state, "removed");
});

test("workspace storage rechecks a parent created at the same time and leaves a conflicting file alone", {
    skip: !POSIX
}, async (context) => {
    const base = home(context);
    const files = localFilesystem(null, null);
    const { mkdirSync } = fs;
    for (const kind of ["directory", "file-before-mkdir", "file-after-mkdir"]) {
        process.env.HOME = path.join(base, kind);
        process.env.XDG_STATE_HOME = path.join(process.env.HOME, "state");
        mkdirSync(process.env.HOME);
        const { root } = locations(files, null);
        const parent = path.dirname(root);
        const race = context.mock.method(fs, "mkdirSync", (target, options) => {
            if (path.resolve(target) === parent) {
                if (kind === "directory") { mkdirSync(target, { mode: 0o700 }); }
                else if (kind === "file-after-mkdir") {
                    mkdirSync(target, options);
                    fs.renameSync(parent, `${parent}-moved`);
                    fs.writeFileSync(parent, "concurrent owner", { flag: "wx" });
                    return;
                }
                else { fs.writeFileSync(parent, "concurrent owner", { flag: "wx" }); }
            }
            mkdirSync(target, options);
        });
        try {
            if (kind === "directory") {
                const workspaces = await store(context, { files });
                const made = await workspaces.create();
                assert.equal(path.dirname(made), root);
                assert.equal(workspaces.removeWorkspace(made).state, "removed");
            } else {
                await assert.rejects(store(context, { files }), (error) =>
                    isMessage("workspaceParentUnverified")(error) || setupRefusal("not-a-folder", "ENOTDIR")(error));
                assert.equal(fs.readFileSync(parent, "utf8"), "concurrent owner");
            }
        } finally { race.mock.restore(); }
    }
});

test("an uncertain writer protects the real workspace from subsequent reclamation", async (context) => {
    home(context);
    const workspaces = await store(context);
    const directory = await workspaces.create();
    const guard = `${directory}/command-in-flight`;
    const writer = Promise.withResolvers();
    const reading = workspaces.command([], () => writer.promise);
    assert.ok(fs.existsSync(guard));
    const later = { settlement: "uncertain", status: 0 };
    writer.resolve(later);
    assert.equal(await reading, later);
    assert.equal(workspaces.canReleaseFiles(), false);
    const reclaimer = await store(context);
    const { lstatSync } = fs;
    const observe = context.mock.method(fs, "lstatSync", (file, ...args) => {
        assert.ok(file !== guard && file !== `${directory}/retain`, "Inspect liveness before reading foreign markers.");
        return lstatSync(file, ...args);
    });
    try { assert.deepEqual(await reclaimer.reclaim(), []); }
    finally { observe.mock.restore(); }
    assert.ok(fs.existsSync(guard));
});

test("the workspace keeps its guard while a second writer still owns it", async (context) => {
    home(context);
    const workspaces = await store(context);
    const directory = await workspaces.create();
    const guard = `${directory}/command-in-flight`;
    const first = Promise.withResolvers();
    const second = Promise.withResolvers();
    const active = workspaces.command([], () => first.promise);
    const overlapping = workspaces.command([], () => second.promise);
    assert.equal(fs.existsSync(guard), true);
    first.resolve({ settlement: "settled" });
    await active;
    assert.equal(workspaces.canReleaseFiles(), false);
    assert.equal(fs.existsSync(guard), true);
    second.resolve({ settlement: "settled" });
    await overlapping;
    assert.equal(fs.existsSync(guard), false);
    assert.equal(workspaces.removeWorkspace(directory).state, "removed");
});

test("writing a marker again with the same text is fine, and anything else is not", async (context) => {
    home(context);
    const workspaces = await store(context);
    const directory = await workspaces.create();
    workspaces.write(`${directory}/marker`, "one");
    workspaces.write(`${directory}/marker`, "one");
    assert.throws(() => workspaces.write(`${directory}/marker`, "two"), { code: "EEXIST" });
    assert.throws(() => workspaces.write(`${directory}/missing/marker`, "one"), { code: "ENOENT" });
    assert.deepEqual(workspaces.entries(directory).sort(), ["marker", "owner.json"]);
    workspaces.remove(`${directory}/marker`);
    assert.equal(workspaces.removeWorkspace(directory).state, "removed");
});

test("workspace markers in a second hard link or above the size bound cannot establish ownership", { skip: !POSIX }, async (context) => {
    const base = home(context);
    const workspaces = await store(context);
    const directory = await workspaces.create();
    const marker = `${directory}/marker`;
    const alias = path.join(base, "second-link");
    workspaces.write(marker, "trusted text");
    fs.linkSync(marker, alias);
    assert.throws(() => workspaces.write(marker, "trusted text"), { code: "EEXIST" });
    assert.equal(fs.readFileSync(alias, "utf8"), "trusted text");
    fs.unlinkSync(alias);
    const oversized = "x".repeat(4097);
    fs.writeFileSync(marker, oversized);
    assert.throws(() => workspaces.write(marker, oversized), { code: "EEXIST" });
    assert.equal(fs.readFileSync(marker, "utf8"), oversized);
    assert.equal(workspaces.removeWorkspace(directory).state, "removed");
});

test("stale workspaces of ended processes are reclaimed, and anything doubtful is left in place", async (context) => {
    home(context);
    const workspaces = await store(context);
    const make = async (change) => {
        const directory = await workspaces.create();
        const owner = JSON.parse(fs.readFileSync(`${directory}/owner.json`, "utf8"));
        fs.rmSync(`${directory}/owner.json`);
        const written = change(directory, owner);
        if (written !== undefined) { fs.writeFileSync(`${directory}/owner.json`, JSON.stringify(written), { mode: 0o600 }); }
        return directory;
    };
    const stale = await make((directory, owner) => ({ ...owner, pid: endedPid() }));
    const alive = await make((directory, owner) => owner);
    const restarted = await make((directory, owner) => ({ ...owner, started: `${owner.started}-earlier` }));
    const retained = await make((directory, owner) => {
        fs.writeFileSync(`${directory}/retain`, "");
        fs.writeFileSync(`${directory}/staged-0.pdf`, "stored recovery");
        return { ...owner, pid: endedPid() };
    });
    const empty = await make((directory, owner) => {
        fs.writeFileSync(`${directory}/command-in-flight`, "");
        fs.writeFileSync(`${directory}/empty.pdf`, "");
        fs.mkdirSync(`${directory}/folder.pdf`);
        return { ...owner, pid: endedPid() };
    });
    const foreign = await make((directory, owner) => ({ ...owner, format: "someone-else" }));
    const linked = await make((directory, owner) => { fs.writeFileSync(`${directory}/real.json`, JSON.stringify(owner)); fs.linkSync(`${directory}/real.json`, `${directory}/owner.json`); return undefined; });
    const markerDirectory = await make((directory) => {
        fs.mkdirSync(`${directory}/owner.json`);
        return undefined;
    });
    const diagnostics = await workspaces.reclaim((directory, journal, marker) => {
        assert.equal(journal, null);
        assert.equal(marker, "retain");
        workspaces.replaceJournal(marker, {
            version: 9, file: "staged-0.pdf", intended: `${directory}/Recovered PDF.pdf`,
            pages: null, claim: null, staging: [], discarded: { identity: "native", size: 0, version: "1", entryIdentity: null }
        });
        fs.unlinkSync(`${directory}/staged-0.pdf`);
        return { release: true, diagnostics: [{ kind: "unreadable-journal-cleared", path: `${directory}/staged-0.pdf` }] };
    });
    assert.deepEqual(diagnostics.map(({ kind }) => kind), ["unreadable-journal-cleared"]);
    for (const removed of [stale, restarted, empty]) { assert.ok(!fs.existsSync(removed)); }
    assert.ok(!fs.existsSync(retained));
    for (const kept of [alive, foreign, linked, markerDirectory]) { assert.ok(fs.existsSync(kept)); }
    assert.equal(fs.statSync(`${markerDirectory}/owner.json`).isDirectory(), true);
});

test("a workspace in the wrong place, of the wrong kind, or under a replaced root is refused", { skip: !POSIX }, async (context) => {
    home(context);
    const workspaces = await store(context);
    const directory = await workspaces.create();
    const root = rootOf(directory);
    const saved = `${directory}-original`;
    fs.renameSync(directory, saved);
    fs.writeFileSync(directory, "replacement");
    assert.equal(workspaces.removeWorkspace(directory).issue.diagnostic.message, message("workspaceNotPrivate"));
    assert.equal(fs.readFileSync(directory, "utf8"), "replacement");
    fs.unlinkSync(directory);
    fs.mkdirSync(directory, { mode: 0o700 });
    assert.equal(workspaces.removeWorkspace(directory).issue.diagnostic.message, message("workspaceUnsafeRemoval"));
    assert.equal(fs.statSync(directory).isDirectory(), true);
    fs.rmdirSync(directory);
    fs.renameSync(saved, directory);
    fs.chmodSync(directory, 0o755);
    assert.equal(workspaces.removeWorkspace(directory).issue.diagnostic.message, message("workspaceNotPrivate"));
    fs.chmodSync(directory, 0o700);
    fs.renameSync(root, `${root}-moved`);
    fs.mkdirSync(root, { mode: 0o700 });
    fs.renameSync(`${root}-moved/${path.basename(directory)}`, directory);
    assert.equal(workspaces.removeWorkspace(directory).issue.diagnostic.message, message("workspaceNamespaceChanged"));
});

test("a root that is not private, or cannot be made, is refused", { skip: !UNPRIVILEGED }, async (context) => {
    const made = home(context);
    const first = await store(context);
    const root = rootOf(await first.create());
    fs.chmodSync(root, 0o755);
    await assert.rejects(store(context), isMessage("workspaceStorageNotPrivate"));
    fs.chmodSync(root, 0o700);
    const blocked = path.join(made, "blocked");
    fs.mkdirSync(blocked, { mode: 0o500 });
    process.env.HOME = blocked;
    process.env.XDG_STATE_HOME = path.join(blocked, "state");
    await assert.rejects(store(context), setupRefusal("denied", "EACCES"));
    fs.writeFileSync(`${made}/file`, "");
    assert.throws(() => createParent(localFilesystem(null, null), `${made}/file/child/`), isMessage("workspaceParentUnverified"));
});

test("a parent made by someone else at the same moment is taken as made, unless it is not a folder", { skip: !POSIX }, (context) => {
    const made = home(context);
    const real = localFilesystem(null, null);
    const { mkdirSync } = fs;
    context.mock.method(fs, "mkdirSync", (target, options) => { mkdirSync(target, options); throw Object.assign(new Error("exists"), { code: "EEXIST" }); });
    createParent(real, `${made}/a/b/`);
    assert.ok(fs.statSync(`${made}/a/b`).isDirectory());
    context.mock.restoreAll();
    // Missing when looked for, then something other than a folder once made.
    let looked = false;
    const swapped = { checked(file) {
        if (!file.endsWith("/swapped")) { return real.checked(file); }
        if (!looked) { looked = true; throw Object.assign(new Error("missing"), { code: "ENOENT" }); }
        return { kind: "file" };
    } };
    assert.throws(() => createParent(swapped, `${made}/swapped`), isMessage("workspaceParentUnverified"));
});

test("a process's start is read from the system, and a process that is gone or hidden says so", async (context) => {
    const commands = commandSession();
    context.after(() => commands.close());
    const native = nativeHelper(context, commands);
    assert.ok(await processStart(process.pid, commands, native));
    assert.equal(await processStart(endedPid(), commands, native), null);
    if (UNPRIVILEGED) { assert.equal(await processStart(1, commands, null), undefined, "a process this user may not signal"); }
    const failing = { request: () => Promise.resolve({ status: 1, stdout: "" }) };
    if (process.platform === "darwin") { assert.equal(await processStart(process.pid, failing, null), undefined); }
    const stopping = { request: () => Promise.reject(new UserCanceled()) };
    if (process.platform === "darwin") { await assert.rejects(processStart(process.pid, stopping, null), { name: "UserCanceled" }); }
    await assert.rejects(processStart(process.pid, commands, { startTime: () => Promise.reject(new UserCanceled()) }), { name: "UserCanceled" });
});

test("on Linux, a start time that cannot be read from /proc is not trusted", { skip: process.platform !== "linux" }, async (context) => {
    home(context);
    const commands = commandSession();
    context.after(() => commands.close());
    const workspaces = await store(context, { commands });
    const { readFileSync } = fs;
    for (const [file, contents] of [[`/proc/${process.pid}/stat`, "1 (name) S x"], ["/proc/sys/kernel/random/boot_id", "\n"]]) {
        const read = context.mock.method(fs, "readFileSync", (input, ...rest) =>
            input === file ? contents : readFileSync(input, ...rest));
        try { await assert.rejects(workspaces.create(), isMessage("workspaceOwnerUnknown")); }
        finally { read.mock.restore(); }
    }
});

test("a workspace whose owner cannot be told, or whose identity cannot be read, is not made", async (context) => {
    home(context);
    const unknown = await store(context, { commands: { request: () => Promise.resolve({ status: 1, stdout: "" }), close: () => undefined } });
    if (process.platform === "darwin") { await assert.rejects(unknown.create(), isMessage("workspaceOwnerUnknown")); }
    const workspaces = await store(context);
    const { lstatSync } = fs;
    context.mock.method(fs, "lstatSync", (file, options) => {
        const stats = lstatSync(file, options);
        return path.basename(String(file)).startsWith("run-") ? Object.assign(Object.create(Object.getPrototypeOf(stats)), stats, { ino: 0n }) : stats;
    });
    await assert.rejects(workspaces.create(), isMessage("workspaceIdentityUnverified"));
});

test("the Windows helper's view of the root and of each workspace is taken", async (context) => {
    home(context);
    const files = localFilesystem(null, null);
    const helper = (overrides) => ({ local: () => Promise.resolve(true), downloads: () => Promise.resolve(null), privateDirectory: (directory) => Promise.resolve(fs.mkdirSync(directory, { recursive: true, mode: 0o700 })), startTime: () => Promise.resolve("start"), ...overrides });
    await assert.rejects(store(context, { files, windows: helper({ local: () => Promise.resolve(false) }) }), isMessage("workspaceParentUnverified"));
    const unverified = { ...files, checked: (file) => (file.endsWith("Workspaces") || file.endsWith("workspaces") ? { kind: "directory", identity: "" } : files.checked(file)) };
    await assert.rejects(store(context, { files: unverified }), isMessage("workspaceStorageUnverified"));
    const windows = helper({});
    const workspaces = await store(context, { files, windows });
    const directory = await workspaces.create();
    const reparse = { ...files, checked: (file) => (file === directory ? { kind: "link" } : files.checked(file)) };
    const viewed = await workspaceStore(reparse, commandSession(), helper({ startTime: () => Promise.resolve("other") }));
    assert.deepEqual(await viewed.reclaim(), []);
    assert.ok(fs.existsSync(directory));
});

test("a workspace with no owner record, or an owner the system will not describe, is left in place", { skip: !UNPRIVILEGED }, async (context) => {
    home(context);
    const workspaces = await store(context);
    const unowned = await workspaces.create();
    fs.rmSync(`${unowned}/owner.json`);
    const hidden = await workspaces.create();
    const owner = JSON.parse(fs.readFileSync(`${hidden}/owner.json`, "utf8"));
    fs.rmSync(`${hidden}/owner.json`);
    fs.writeFileSync(`${hidden}/owner.json`, JSON.stringify({ ...owner, pid: 1 }), { mode: 0o600 });
    assert.deepEqual(await workspaces.reclaim(), []);
    assert.ok(fs.existsSync(unowned));
    assert.ok(fs.existsSync(hidden));
});

test("a workspace removed after it was listed is nobody's concern, and a stop during reclaim is a stop", async (context) => {
    home(context);
    const workspaces = await store(context);
    const gone = await workspaces.create();
    const root = rootOf(gone);
    fs.rmSync(gone, { recursive: true });
    const { readdirSync } = fs;
    context.mock.method(fs, "readdirSync", (target, ...rest) => (String(target).replaceAll("\\", "/") === root ? [path.basename(gone)] : readdirSync(target, ...rest)));
    assert.deepEqual(await workspaces.reclaim(), []);
    context.mock.method(fs, "readdirSync", readdirSync);
    const helper = { local: () => Promise.resolve(true), downloads: () => Promise.resolve(null), privateDirectory: (directory) => Promise.resolve(fs.mkdirSync(directory, { recursive: true, mode: 0o700 })), startTime: () => Promise.resolve("start") };
    const watched = await store(context, { windows: helper });
    await watched.create();
    const stopping = await store(context, { windows: { ...helper, startTime: () => Promise.reject(new UserCanceled()) } });
    await assert.rejects(stopping.reclaim(), { name: "UserCanceled" });
    const fault = new TypeError("Unexpected workspace observation fault.");
    const { lstatSync } = fs;
    const broken = context.mock.method(fs, "lstatSync", (file, ...args) => {
        if (String(file).replaceAll("\\", "/").startsWith(`${root}/run-`)) { throw fault; }
        return lstatSync(file, ...args);
    });
    try { await assert.rejects(watched.reclaim(), (error) => error === fault); }
    finally { broken.mock.restore(); }
});

test("a root whose folder cannot be written in is refused", { skip: !UNPRIVILEGED }, async (context) => {
    home(context);
    const first = await store(context);
    const root = rootOf(await first.create());
    fs.rmSync(root, { recursive: true });
    fs.chmodSync(path.dirname(root), 0o500);
    try { await assert.rejects(store(context), setupRefusal("denied", "EACCES")); }
    finally { fs.chmodSync(path.dirname(root), 0o700); }
});

test("Linux workspace storage ignores relative XDG state settings", { skip: process.platform !== "linux" }, (context) => {
    const root = home(context);
    process.env.XDG_STATE_HOME = "relative-state";
    const location = locations(localFilesystem(null, null), null);
    assert.deepEqual([location.variable, location.value, location.root],
        ["HOME", root, path.join(root, ".local/state/image-files-to-pdf/workspaces")]);
});
