"use strict";

/*
 * Reading sources safely on a real filesystem: what a path is, whether a file
 * stayed the same while it was read, and what a folder lists. A file that
 * changes is changed for real, at the moment the code reads it; only failures
 * a filesystem cannot be made to produce on cue are injected.
 */

const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const { execFileSync } = require("node:child_process");
const { imagesInFolder } = require("../../../src/application/expand.js");
const { darwinHelper } = require("../../../src/engine/platform/darwin.js");
const { windowsNative } = require("../../../src/engine/platform/win32.js");
const { Buffer } = require("node:buffer");
const { inspectModule } = require("../../unit/ports/inspect-module.cjs");
const { copyHandle } = require("../../../src/engine/file-copy.js");
const { localFilesystem } = require("../../../src/engine/filesystem.js");
const { UserCanceled } = require("../../../src/core/errors.js");
const { message } = require("../../../src/core/messages.js");

const FILESYSTEM = require.resolve("../../../src/engine/filesystem.js");
const { identity } = inspectModule(FILESYSTEM, ["identity"]);
const POSIX = process.platform !== "win32";
const UNPRIVILEGED = POSIX && process.getuid?.() !== 0;

function folder(context) {
    const made = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "iftp-files-")));
    context.after(() => { fs.chmodSync(made, 0o700); fs.rmSync(made, { recursive: true, force: true }); });
    return made.replaceAll("\\", "/");
}

async function openFolder(tree, directory, explicit = true) {
    return tree.entries(directory, await tree.inspect(directory), explicit);
}

function source(context, content = "0123456789") {
    const file = `${folder(context)}/source.bin`;
    fs.writeFileSync(file, content);
    return file;
}

// A macOS helper's answers, for the cases about what it answers.
const answering = (reply) => ({ request: ({ paths }) => Promise.resolve(reply(paths)) });
const plain = answering((paths) => paths.map(() => ({ hidden: false, package: false, alias: false })));

const isMessage = (id, params = {}) => (error) => error.message === message(id, params);

test("a path through a link, or through a file, is not followed", { skip: !POSIX }, async (context) => {
    const base = folder(context);
    fs.mkdirSync(`${base}/real`);
    fs.writeFileSync(`${base}/real/a.png`, "x");
    fs.symlinkSync(`${base}/real`, `${base}/linked`);
    const files = localFilesystem(null, null);
    assert.equal((await files.tree.inspect(`${base}/linked/a.png`)).kind, "link");
    assert.equal((await files.tree.inspect(`${base}/real/a.png/child`)).kind, "unexaminable");
});

test("what cannot be looked at is told apart from what is missing", { skip: !UNPRIVILEGED }, async (context) => {
    const base = folder(context);
    fs.mkdirSync(`${base}/closed`);
    fs.chmodSync(`${base}/closed`, 0o000);
    const files = localFilesystem(null, null);
    try { assert.equal((await files.tree.inspect(`${base}/closed/a.png`)).kind, "unreadable"); }
    finally { fs.chmodSync(`${base}/closed`, 0o700); }
    assert.equal((await files.tree.inspect(`${base}/${"n".repeat(300)}`)).kind, "unexaminable", "a name too long for the filesystem");
});

test("a folder is not a source, and a folder that is not one has no identity", async (context) => {
    const base = folder(context);
    const files = localFilesystem(null, null);
    await assert.rejects(files.sources.facts(base), isMessage("sourceIdentityUnverified"));
    await assert.rejects(files.sources.facts(`${base}/missing`), isMessage("sourceUnexaminable"));
    assert.throws(() => files.directoryIdentity(source(context)), (error) => error.message.startsWith(message("destinationDirectoryUnverified", { directory: "" }).slice(0, 20)));
    assert.equal(identity({ ino: 0n, dev: 1n }), "", "a filesystem without inode numbers gives no identity");
    const file = source(context);
    assert.deepEqual(await openFolder(files.tree, file), { kind: "changed", path: file }, "a file lists nothing");
});

test("a source that changes during an awaited capture is refused", async (context) => {
    const out = folder(context);
    const growing = source(context);
    const shrinking = source(context);
    const replaced = source(context);
    for (const [file, name, mutate] of [
        [growing, "grown", () => fs.appendFileSync(growing, "more")],
        [shrinking, "shrunk", () => fs.truncateSync(shrinking, 0)],
        [replaced, "replaced", () => { fs.renameSync(replaced, `${replaced}.old`); fs.writeFileSync(replaced, "new"); }]
    ]) {
        let checkpoint = true;
        const files = localFilesystem(null, null, () => {
            if (checkpoint) { checkpoint = false; mutate(); }
        });
        const before = await files.sources.facts(file);
        await assert.rejects(files.sources.capture(file, `${out}/${name}`, before), (error) => error.issues?.length === 1);
    }
});

test("capture observes Stop between awaited blocks and closes private output", async (context) => {
    const file = source(context, Buffer.alloc(3 * 1024 * 1024));
    const output = `${folder(context)}/partial`;
    let checkpoints = 0;
    const files = localFilesystem(null, null, () => {
        checkpoints += 1;
        if (checkpoints === 3) { throw new UserCanceled(); }
    });
    const before = await files.sources.facts(file);
    await assert.rejects(files.sources.capture(file, output, before), UserCanceled);
    assert.equal(fs.statSync(output).size, 1024 * 1024);
    fs.rmSync(output);
    assert.equal(fs.statSync(file).size, 3 * 1024 * 1024);
});

test("the verified private capture refuses a same-size filename substitution", async (context) => {
    const file = source(context, "original");
    const output = `${folder(context)}/captured`;
    const files = localFilesystem(null, null);
    const captured = await files.sources.capture(file, output, await files.sources.facts(file));
    files.sources.verifyCaptured(captured);
    fs.renameSync(output, `${output}.old`);
    fs.writeFileSync(output, "replaced");
    assert.throws(() => files.sources.verifyCaptured(captured), ({ issues }) => issues[0].source === file);
});

test("a source replaced between its facts and its opening, or not the one expected, is refused", async (context) => {
    const files = localFilesystem(null, null);
    const file = source(context);
    const before = await files.sources.facts(file);
    fs.writeFileSync(file, "different content");
    await assert.rejects(files.sources.prefix(file, before), (error) => error.issues?.[0]?.message === message("sourceChanged"));
    const { open } = fs.promises;
    const replaced = source(context);
    context.mock.method(fs.promises, "open", (target, ...rest) => {
        if (target === replaced) { fs.writeFileSync(replaced, "replaced before opening"); }
        return open(target, ...rest);
    });
    await assert.rejects(files.sources.pngPictures(replaced), (error) => error.issues?.[0]?.message === message("sourceChanged"));
});

test("a copy retries short writes and refuses a zero write or mismatched size", async (context) => {
    const base = folder(context);
    const file = source(context);
    await using input = await fs.promises.open(file, "r");
    await using target = await fs.promises.open(`${base}/target`, "wx");
    const checkpoint = () => undefined;
    await assert.rejects(copyHandle(input, target, 2 ** 53 + 2, checkpoint), isMessage("sourceSizeUnrepresentable"));
    await assert.rejects(copyHandle(input, { write: () => ({ bytesWritten: 0 }) }, 10, checkpoint), isMessage("privateCopyUnwritable"));
    await assert.rejects(copyHandle(input, { write: () => ({ bytesWritten: 10 }), stat: () => ({ size: 0n }) }, 10, checkpoint),
        isMessage("privateCopySizeUnverified"));
    let writes = 0;
    const shortWriter = {
        write(data, offset, length) { writes += 1; return target.write(data, offset, Math.min(3, length)); },
        stat: () => target.stat({ bigint: true })
    };
    await copyHandle(input, shortWriter, 10, checkpoint);
    assert.equal(writes, 4);
    assert.equal(fs.readFileSync(`${base}/target`, "utf8"), "0123456789");
});

test("a capture onto a name already taken fails as a capture, and a stop is not turned into a fault", async (context) => {
    const file = source(context);
    const taken = `${folder(context)}/taken`;
    fs.writeFileSync(taken, "");
    const files = localFilesystem(null, null);
    await assert.rejects(files.sources.capture(file, taken, await files.sources.facts(file)), (error) => error.issues?.[0]?.message === message("sourceCaptureFailed"));
    const stopping = localFilesystem({ local: () => Promise.reject(new UserCanceled()) }, null);
    await assert.rejects(stopping.sources.capture(file, `${folder(context)}/out`), { name: "UserCanceled" });
    await assert.rejects(stopping.tree.inspect(file), { name: "UserCanceled" });
    await assert.rejects(stopping.tree.entries(path.dirname(file), { identity: "selected" }, true), { name: "UserCanceled" });
    const { readSync } = fs;
    context.mock.method(fs, "readSync", () => { throw Object.assign(new Error("device failed"), { code: "EIO" }); });
    const facts = await files.sources.facts(file);
    await assert.rejects(files.sources.prefix(file, facts), isMessage("sourceUnexaminable"));
    context.mock.method(fs, "readSync", readSync);
});

test("a file a cloud provider changes while bringing it down is refused", async (context) => {
    const file = source(context);
    const hydrating = localFilesystem({ local: () => Promise.resolve(true), hydrateCloudFile: (target) => { fs.appendFileSync(target, "downloaded"); return Promise.resolve(true); } }, null);
    await assert.rejects(hydrating.sources.facts(file), (error) => error.issues?.[0]?.message === message("sourceChanged"));
    const remote = localFilesystem({ local: () => Promise.resolve(false) }, null);
    assert.equal((await remote.tree.inspect(file)).kind, "unexaminable", "a file on a drive that is not local");
});

test("the macOS helper's word on packages and aliases is taken, and a muddled answer is not", async (context) => {
    const base = folder(context);
    fs.writeFileSync(`${base}/a.png`, "x");
    const kind = async (helper) => (await localFilesystem(null, helper).tree.inspect(`${base}/a.png`)).kind;
    assert.equal(await kind(answering((paths) => paths.map((entry, index) => ({ hidden: false, package: false, alias: index === paths.length - 1 })))), "link");
    assert.equal(await kind(answering(() => [])), "unexaminable");
    assert.equal(await kind(answering((paths) => paths.map(() => ({ hidden: false, package: "no", alias: false })))), "unexaminable");
    assert.equal(await kind(plain), "file");
    const listing = (reply) => localFilesystem(null, answering(reply));
    const remembered = listing((paths) => paths.map((entry) => ({ hidden: false, package: entry.endsWith(".app"), alias: entry.endsWith("alias") })));
    fs.mkdirSync(`${base}/Thing.app`);
    fs.writeFileSync(`${base}/alias`, "");
    const opened = await openFolder(remembered.tree, base);
    assert.deepEqual(opened.names.sort(), ["Thing.app", "a.png", "alias"]);
    assert.deepEqual([(await remembered.tree.inspect(`${base}/Thing.app`)).kind, (await opened.inspect("Thing.app")).kind, (await opened.inspect("alias")).kind], ["package", "package", "link"]);
    // The folder's own check is answered plainly; only what is said about its children is odd.
    const childrenOnly = (record) => listing((paths) => paths.map((entry) => (path.dirname(entry) === base ? record : { package: false, alias: false, hidden: false })));
    for (const record of [{ package: 1, alias: false }, { package: false, alias: "no" }, null]) {
        const odd = childrenOnly(record);
        const openedOdd = await openFolder(odd.tree, base);
        assert.equal((await openedOdd.inspect("a.png")).kind, "unexaminable", JSON.stringify(record));
    }
    let asked = 0;
    const notList = listing((paths) => { asked += 1; return asked <= 2 ? paths.map(() => ({ hidden: false, package: false, alias: false })) : {}; });
    assert.deepEqual(await openFolder(notList.tree, base), { kind: "unreadable", path: base }, "an answer that is not a list lists nothing");
    assert.deepEqual(await openFolder(listing(() => []).tree, base), { kind: "unreadable", path: base }, "an incomplete answer lists nothing");
    fs.mkdirSync(`${base}/empty`);
    assert.deepEqual((await openFolder(localFilesystem(null, plain).tree, `${base}/empty`)).names, [], "an empty folder asks nothing more");
});

test("a child that disappears while its folder is listed is left out", async (context) => {
    const base = folder(context);
    fs.writeFileSync(`${base}/stays.png`, "x");
    fs.writeFileSync(`${base}/goes.png`, "x");
    const { lstatSync } = fs;
    context.mock.method(fs, "lstatSync", (file, ...rest) => {
        if (String(file).endsWith("goes.png")) { throw Object.assign(new Error("gone"), { code: "ENOENT" }); }
        return lstatSync(file, ...rest);
    });
    const listed = await openFolder(localFilesystem(null, plain).tree, base);
    assert.deepEqual(listed.names.sort(), ["goes.png", "stays.png"]);
    assert.deepEqual(await listed.inspect("goes.png"), { kind: "missing" });
});

test("Windows listing reconciles exact native names and retains hidden facts", async (context) => {
    const base = folder(context);
    for (const name of ["visible.png", "hidden.png", "changed.png", "\uFFFD.png"]) {
        fs.writeFileSync(`${base}/${name}`, "fixture");
    }
    const native = {
        local: () => true,
        entries: () => [
            { name: "visible.png", hidden: false }, { name: "hidden.png", hidden: true },
            { name: "\uFFFD.png", hidden: false }, { name: "changed.png", hidden: false }
        ]
    };
    const { tree, sources } = localFilesystem(native, null);
    const listed = await openFolder(tree, base);
    assert.equal(listed.names.length, 4);
    fs.appendFileSync(`${base}/changed.png`, " selection changed");
    assert.equal((await listed.inspect("changed.png")).kind, "changed");
    assert.equal((await listed.inspect("\uFFFD.png")).kind, "file");
    assert.equal((await listed.inspect("hidden.png")).hidden, true);
    assert.equal((await tree.inspect(`${base}/hidden.png`)).kind, "file");
    const selected = await listed.inspect("visible.png");
    assert.equal(selected.kind, "file");
    fs.appendFileSync(`${base}/visible.png`, " admission changed");
    await assert.rejects(() => sources.facts(`${base}/visible.png`, selected), /changed after selection/u);
});

test("malformed Windows listings fail closed, including ambiguous names", async (context) => {
    const base = folder(context);
    fs.writeFileSync(`${base}/photo.png`, "fixture");
    for (const reply of [{}, [], [null], [{ name: "photo.png", hidden: 0 }], [{ name: "PHOTO.png", hidden: false }],
        [{ name: "photo.png", hidden: true }, { name: "photo.png", hidden: false }]]) {
        const { tree } = localFilesystem({ local: () => true, entries: () => reply }, null);
        assert.deepEqual(await openFolder(tree, base), { kind: "unreadable", path: base });
    }
});

test("macOS does not transfer a listed symlink’s hidden facts to a replacement", { skip: !POSIX }, async (context) => {
    const base = folder(context);
    const link = `${base}/link`;
    fs.symlinkSync(`${base}/missing`, link);
    const requests = [];
    const helper = answering((paths) => {
        requests.push(paths);
        return paths.map((file) => ({ package: false, alias: file === link, hidden: file === link }));
    });
    const { tree } = localFilesystem(null, helper);
    assert.equal((await tree.inspect(link)).kind, "link");
    assert.deepEqual(requests, []);
    const listed = await openFolder(tree, base);
    assert.deepEqual(listed.names, ["link"]);
    assert.equal((await listed.inspect("link")).hidden, true);
    fs.unlinkSync(link);
    fs.symlinkSync(`${base}/also-missing`, link);
    assert.deepEqual(await listed.inspect("link"), { folder: "changed", path: base });
    assert.ok(requests.some((paths) => paths.length === 1 && paths[0] === link));
});

test("Linux enumeration distinguishes a valid replacement character from undecodable bytes", { skip: process.platform !== "linux" }, async (context) => {
    const base = folder(context);
    const raw = Buffer.concat([Buffer.from(`${base}/`), Buffer.from([0xff, 0x2e, 0x70])]);
    fs.writeFileSync(raw, "");
    fs.writeFileSync(`${base}/\uFFFD.png`, "");
    fs.writeFileSync(`${base}/plain.png`, "");
    try {
        const listing = await openFolder(localFilesystem(null, null).tree, base);
        assert.deepEqual(listing.names.sort(), ["plain.png", "\uFFFD.png"]);
        assert.deepEqual(listing.unrepresentable, ["0xff2e70"]);
    } finally { fs.unlinkSync(raw); }
});

test("on Windows, names Windows cannot reach in the ordinary way are not listed", { skip: POSIX }, async (context) => {
    const base = folder(context);
    fs.writeFileSync(path.toNamespacedPath(`${base}/trailing.`), "");
    fs.writeFileSync(`${base}/plain.png`, "");
    const { names } = await openFolder(localFilesystem(null, null).tree, base);
    assert.deepEqual(names, ["plain.png"]);
});

async function walkAtEntry(tree, root, nested, change) {
    const evidence = { skipped: [], refused: [] };
    const checkedTree = { ...tree, entries(directory, discovered, explicit) {
        if (directory === nested) { change(); }
        return tree.entries(directory, discovered, explicit);
    } };
    const found = await imagesInFolder(checkedTree, { ...await tree.inspect(root), path: root }, true, {
        skip: (file, code) => evidence.skipped.push({ path: file, code }),
        refuse: (file, code) => evidence.refused.push({ path: file, code })
    });
    return { found, ...evidence };
}

for (const host of ["darwin", "win32"]) {
    test(`native ${host} rechecks hidden status at descent and still accepts a hidden explicit root`, { skip: process.platform !== host }, async (context) => {
        const root = folder(context);
        const nested = `${root}/nested`;
        fs.mkdirSync(nested);
        fs.writeFileSync(`${nested}/page.png`, "fixture");
        const mac = host === "darwin" ? darwinHelper() : null;
        const windows = host === "win32" ? windowsNative({ stopped: () => false }) : null;
        context.after(() => (mac ?? windows).close());
        const { tree } = localFilesystem(windows, mac);
        const hide = () => host === "darwin" ? execFileSync("chflags", ["hidden", nested])
            : execFileSync("attrib.exe", ["+h", path.win32.normalize(nested)]);
        assert.deepEqual(await walkAtEntry(tree, root, nested, hide), {
            found: [], skipped: [{ path: nested, code: "hidden" }], refused: [{ path: root, code: "empty-folder" }]
        });
        assert.deepEqual((await openFolder(tree, nested)).names, ["page.png"]);
    });
}

test("a replacement at descent cannot introduce source candidates", async (context) => {
    const root = folder(context);
    const nested = `${root}/nested`;
    fs.mkdirSync(nested);
    fs.writeFileSync(`${nested}/original.png`, "original");
    const { tree } = localFilesystem(null, null);
    const { lstatSync } = fs;
    const replace = () => {
        // Isolate the child's identity check from filesystem-specific updates to its parent.
        const observedRoot = lstatSync(root, { bigint: true });
        fs.renameSync(nested, `${root}/renamed`);
        fs.mkdirSync(nested);
        fs.writeFileSync(`${nested}/injected.png`, "replacement");
        context.mock.method(fs, "lstatSync", (target, options) => target === root ? observedRoot : lstatSync(target, options));
    };
    assert.deepEqual(await walkAtEntry(tree, root, nested, replace), {
        found: [], skipped: [], refused: [{ path: nested, code: "folder-changed" }]
    });
});

test("an unchanged directory can be entered, and a contents change at entry is refused", async (context) => {
    const root = folder(context);
    const nested = `${root}/nested`;
    fs.mkdirSync(nested);
    fs.writeFileSync(`${nested}/page.png`, "fixture");
    const { tree } = localFilesystem(null, null);
    const discovered = await tree.inspect(nested);
    assert.deepEqual((await tree.entries(nested, discovered, false)).names, ["page.png"]);
    fs.writeFileSync(`${nested}/late.png`, "fixture");
    fs.utimesSync(nested, new Date(0), new Date(0));
    assert.deepEqual(await tree.entries(nested, discovered, false), { kind: "changed", path: nested });
    fs.renameSync(nested, `${root}/renamed`);
    assert.deepEqual(await tree.entries(nested, discovered, false), { kind: "unreadable", path: nested });
});

test("a discovered folder must stay stable while native metadata and names are read", async (context) => {
    const base = folder(context);
    const nested = `${base}/nested`;
    fs.mkdirSync(nested);
    fs.writeFileSync(`${nested}/page.png`, "fixture");
    let hidden = () => null;
    let list = () => assert.fail("An unverified directory was enumerated.");
    const { tree } = localFilesystem({ local: () => true, hidden: () => hidden(), entries: () => list() }, null);
    const discovered = await tree.inspect(nested);
    assert.deepEqual(await tree.entries(nested, discovered, false), { kind: "unreadable", path: nested });

    const change = () => fs.utimesSync(nested, new Date(0), new Date(0));
    hidden = () => { change(); return false; };
    assert.deepEqual(await tree.entries(nested, discovered, false), { kind: "changed", path: nested });

    const beforeListing = await tree.inspect(nested);
    hidden = () => false;
    list = () => {
        fs.writeFileSync(`${nested}/late.png`, "fixture");
        return [{ name: "page.png", hidden: false }];
    };
    assert.deepEqual(await tree.entries(nested, beforeListing, false), { kind: "changed", path: nested });
});
