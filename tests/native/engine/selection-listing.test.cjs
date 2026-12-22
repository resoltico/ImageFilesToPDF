"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const { execFileSync } = require("node:child_process");
const { collectImageFiles } = require("../../../src/application/admission.js");
const { localFilesystem } = require("../../../src/engine/filesystem.js");
const { OperationError, UserCanceled } = require("../../../src/core/errors.js");
const { darwinHelper } = require("../../../src/engine/platform/darwin.js");
const { windowsNative } = require("../../../src/engine/platform/win32.js");
const { pngFixtures } = require("../../integration/lib/png-fixtures.cjs");

const host = process.platform;

function nativeTree(context) {
    const mac = host === "darwin" ? darwinHelper() : null;
    const windows = host === "win32" ? windowsNative({ stopped: () => false }) : null;
    context.after(() => (mac ?? windows)?.close());
    return localFilesystem(windows, mac).tree;
}

function fixture(context) {
    const scratch = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "iftp-listing-"))).replaceAll("\\", "/");
    context.after(() => fs.rmSync(scratch, { recursive: true, force: true }));
    const root = `${scratch}/root`;
    const nested = `${root}/nested`;
    const fresh = `${scratch}/fresh`;
    const explicit = `${scratch}/direct.png`;
    fs.mkdirSync(nested, { recursive: true });
    fs.mkdirSync(fresh);
    const { still } = pngFixtures();
    for (const file of [`${nested}/page.png`, `${fresh}/page.png`, explicit]) { fs.writeFileSync(file, still); }
    return { scratch, root, nested, fresh, explicit };
}

const select = (tree, ...paths) => collectImageFiles({ fileKind: async (file) => (await tree.inspect(file)).kind },
    paths.map((file) => ({ path: file })), tree, { recursive: true });

function replaceWith(area, directory) {
    fs.renameSync(directory, `${area.scratch}/away`);
    fs.renameSync(area.fresh, directory);
}

test("selection distinguishes a denied ancestor, cancellation and unexpected observation faults", {
    skip: host === "win32" || process.getuid?.() === 0
}, async (context) => {
    const area = fixture(context);
    const { tree } = localFilesystem(null, null);
    const expected = await tree.inspect(area.nested);
    assert.deepEqual((await tree.entries(area.nested, expected, true)).names, ["page.png"]);
    fs.chmodSync(area.root, 0o600);
    try {
        await assert.rejects(fs.promises.lstat(area.nested), { code: "EACCES" });
        assert.equal((await tree.inspect(area.nested)).kind, "unreadable");
        assert.deepEqual(await tree.entries(area.nested, expected, true), { kind: "unreadable", path: area.nested });
    } finally { fs.chmodSync(area.root, 0o700); }

    const { lstatSync, readdirSync } = fs;
    for (const error of [new TypeError("selection observation failed"), new UserCanceled()]) {
        const observer = context.mock.method(fs, "lstatSync", (target, ...args) => {
            if (target === area.nested) { throw error; }
            return lstatSync(target, ...args);
        });
        try {
            await assert.rejects(tree.inspect(area.nested), (fault) => fault === error);
            await assert.rejects(tree.entries(area.nested, expected, true), (fault) => fault === error);
        } finally { observer.mock.restore(); }
    }
    const unreadableListing = new TypeError("listing observation failed");
    context.mock.method(fs, "readdirSync", (target, ...args) => {
        if (target === area.nested) { throw unreadableListing; }
        return readdirSync(target, ...args);
    });
    await assert.rejects(tree.entries(area.nested, expected, true), (fault) => fault === unreadableListing);
});

test("a replacement at the selected root cannot supply the listing", async (context) => {
    const area = fixture(context);
    const tree = nativeTree(context);
    const original = await tree.inspect(area.root);
    const replacement = await tree.inspect(area.fresh);
    assert.notEqual(original.identity, replacement.identity);
    const raced = { ...tree, entries(directory, expected, explicit) {
        if (directory === area.root) { replaceWith(area, area.root); }
        return tree.entries(directory, expected, explicit);
    } };
    const result = await select(raced, area.root, area.explicit);
    assert.deepEqual(result.images.map(({ path: file }) => file), [area.explicit]);
    assert.deepEqual(result.rejected.map(({ code, path: file }) => [file, code]), [[area.root, "folder-changed"]]);
});

test("a discovered folder replaced after listing cannot contribute a child with the same name", async (context) => {
    const area = fixture(context);
    const tree = nativeTree(context);
    const stable = await select(tree, area.root);
    const original = await tree.inspect(`${area.nested}/page.png`);
    const replacement = await tree.inspect(`${area.fresh}/page.png`);
    assert.notEqual(original.identity, replacement.identity);
    assert.deepEqual(stable.images.map(({ identity }) => identity), [original.identity]);
    const { lstatSync } = fs;
    const raced = { ...tree, async entries(directory, expected, explicit) {
        const listing = await tree.entries(directory, expected, explicit);
        if (directory === area.nested) {
            // Hold the root observation stable so refusal must come from the listed folder.
            const observedRoot = lstatSync(area.root, { bigint: true });
            replaceWith(area, area.nested);
            context.mock.method(fs, "lstatSync", (target, options) => target === area.root ? observedRoot : lstatSync(target, options));
        }
        return listing;
    } };
    const result = await select(raced, area.root);
    assert.deepEqual(result.images, []);
    assert.deepEqual(result.skipped, []);
    assert.deepEqual(result.rejected.map(({ code, path: file }) => [file, code]), [[area.nested, "folder-changed"]]);
});

test("an already listed parent that becomes platform-hidden is skipped unless explicitly selected",
    { skip: host !== "darwin" && host !== "win32" }, async (context) => {
        const area = fixture(context);
        const tree = nativeTree(context);
        const raced = { ...tree, async entries(directory, expected, explicit) {
            const listing = await tree.entries(directory, expected, explicit);
            if (directory === area.nested) {
                if (host === "darwin") { execFileSync("chflags", ["hidden", directory]); }
                else { execFileSync("attrib.exe", ["+h", path.win32.normalize(directory)]); }
            }
            return listing;
        } };
        const result = await select(raced, area.root);
        assert.deepEqual(result.images, []);
        assert.deepEqual(result.skipped, [{ path: area.nested, code: "hidden" }]);
        assert.deepEqual(result.rejected.map(({ code, path: file }) => [file, code]), [[area.root, "empty-folder"]]);
        const explicit = await select(tree, area.nested);
        assert.deepEqual(explicit.images.map(({ path: file }) => file), [`${area.nested}/page.png`]);
        assert.deepEqual(explicit.rejected, []);
    });

test("child observations remain bound to their own listing after a change and a second listing", async (context) => {
    const area = fixture(context);
    const tree = nativeTree(context);
    const expected = await tree.inspect(area.nested);
    const first = await tree.entries(area.nested, expected, true);
    const file = `${area.nested}/page.png`;
    const before = await first.inspect("page.png");
    fs.appendFileSync(file, "changed");
    const fresh = await tree.entries(area.nested, expected, true);
    assert.equal((await fresh.inspect("page.png")).kind, "file");
    assert.deepEqual(await first.inspect("page.png"), { kind: "changed" });
    assert.equal((await tree.inspect(file)).identity, before.identity);
});

test("an old listing cannot adopt a changed child even when the parent observation still matches", async (context) => {
    const area = fixture(context);
    const tree = nativeTree(context);
    const parent = fs.lstatSync(area.nested, { bigint: true });
    const listing = await tree.entries(area.nested, await tree.inspect(area.nested), true);
    const file = `${area.nested}/page.png`;
    fs.renameSync(file, `${area.scratch}/original.png`);
    fs.mkdirSync(file);
    const { lstatSync } = fs;
    context.mock.method(fs, "lstatSync", (target, options) => target === area.nested ? parent : lstatSync(target, options));
    assert.deepEqual(await listing.inspect("page.png"), { kind: "changed" });
});

test("a missing observation is refused and can't acquire an identity on later inspection", async (context) => {
    const area = fixture(context);
    const { tree } = localFilesystem(null, null);
    const file = `${area.nested}/page.png`;
    const unknown = fs.lstatSync(file, { bigint: true });
    unknown.ino = 0n;
    const { lstatSync } = fs;
    let known = false;
    context.mock.method(fs, "lstatSync", (target, options) => target === file && !known ? unknown : lstatSync(target, options));
    const expected = await tree.inspect(area.nested);
    assert.deepEqual(await tree.entries(area.nested, { ...expected, identity: "" }, true), { kind: "unreadable", path: area.nested });
    const listing = await tree.entries(area.nested, expected, true);
    known = true;
    assert.deepEqual(await listing.inspect("page.png"), { kind: "unexaminable" });
});

test("listing consumption rechecks the parent after examining a child", async (context) => {
    const area = fixture(context);
    const { tree } = localFilesystem(null, null);
    const listing = await tree.entries(area.nested, await tree.inspect(area.nested), true);
    const { lstatSync } = fs;
    context.mock.method(fs, "lstatSync", (target, options) => {
        const observed = lstatSync(target, options);
        if (target === `${area.nested}/page.png`) { replaceWith(area, area.nested); }
        return observed;
    });
    assert.deepEqual(await listing.inspect("page.png"), { folder: "changed", path: area.nested });
});

test("a listing distinguishes Stop from a parent that can no longer be inspected", async (context) => {
    const area = fixture(context);
    let stopped = false;
    const helper = { request({ paths }) {
        if (stopped) { throw new UserCanceled(); }
        return paths.map(() => ({ hidden: false, package: false, alias: false }));
    } };
    const { tree } = localFilesystem(null, helper);
    const listing = await tree.entries(area.nested, await tree.inspect(area.nested), true);
    stopped = true;
    await assert.rejects(() => listing.validate(), UserCanceled);
    fs.renameSync(area.nested, `${area.scratch}/renamed`);
    assert.deepEqual(await listing.inspect("page.png"), { folder: "unreadable", path: area.nested });
});

test("a discovered ancestor hidden after a deeper listing invalidates that entire branch",
    { skip: host !== "darwin" && host !== "win32" }, async (context) => {
        const area = fixture(context);
        const tree = nativeTree(context);
        const parent = `${area.root}/parent`;
        const nested = `${parent}/nested`;
        fs.mkdirSync(parent);
        fs.renameSync(area.nested, nested);
        fs.copyFileSync(area.explicit, `${parent}/early.png`);
        fs.writeFileSync(`${parent}/known.txt`, "unsupported");
        const control = await select(tree, area.root, area.explicit);
        assert.equal(control.images.length, 3);
        assert.deepEqual(control.rejected, []);
        const raced = { ...tree, async entries(directory, expected, explicit) {
            const listing = await tree.entries(directory, expected, explicit);
            if (directory === nested) {
                if (host === "darwin") { execFileSync("chflags", ["hidden", parent]); }
                else { execFileSync("attrib.exe", ["+h", path.win32.normalize(parent)]); }
            }
            return listing;
        } };
        const result = await select(raced, area.root, area.explicit);
        assert.deepEqual(result.images.map(({ path: file }) => file), [area.explicit]);
        assert.deepEqual(result.skipped, [
            { path: `${parent}/known.txt`, code: "unsupported-format" },
            { path: parent, code: "hidden" }
        ]);
        assert.deepEqual(result.rejected.map(({ code }) => code), ["empty-folder"]);
        const explicit = await select(tree, parent);
        assert.equal(explicit.images.length, 2);
    });

test("native policy reads scale with folder handoffs, including a change without a new stat version", async (context) => {
    const area = fixture(context);
    const names = Array.from({ length: 60 }, (unused, index) => `note-${index}.txt`);
    for (const name of names) { fs.writeFileSync(`${area.nested}/${name}`, ""); }
    let hidden = false;
    let checks = 0;
    const windows = {
        local: () => true,
        entries: () => [...names, "page.png"].map((name) => ({ name, hidden: false })),
        hidden() { checks += 1; return hidden; }
    };
    const { tree } = localFilesystem(windows, null);
    const expected = await tree.inspect(area.nested);
    const listing = await tree.entries(area.nested, expected, false);
    assert.equal(await listing.validate(), null);
    for (const name of names) { assert.equal((await listing.inspect(name)).kind, "file"); }
    assert.equal(checks, 2);
    hidden = true;
    assert.equal((await tree.inspect(area.nested)).version, expected.version);
    assert.deepEqual(await listing.validate(), { kind: "hidden", path: area.nested });
    assert.equal(checks, 3);
});

test("an inconsistent stat is refused even if the native recheck sees the earlier version again", async (context) => {
    const area = fixture(context);
    const { tree } = localFilesystem(null, null);
    const listing = await tree.entries(area.nested, await tree.inspect(area.nested), true);
    const { lstatSync } = fs;
    let first = true;
    context.mock.method(fs, "lstatSync", (target, options) => {
        const observed = lstatSync(target, options);
        if (target === area.nested && first) {
            first = false;
            observed.mtimeNs += 1n;
        }
        return observed;
    });
    assert.deepEqual(await listing.inspect("page.png"), { folder: "changed", path: area.nested });
});

test("a native name-read failure refuses the folder and preserves Stop separately", async (context) => {
    const area = fixture(context);
    const windows = { local: () => true, entries() { throw Object.assign(new Error("Cannot read native names."), { code: "EIO" }); } };
    const { tree } = localFilesystem(windows, null);
    const expected = await tree.inspect(area.nested);
    assert.deepEqual(await tree.entries(area.nested, expected, true), { kind: "unreadable", path: area.nested });
    windows.entries = () => { throw new OperationError("The native helper could not list the folder."); };
    assert.deepEqual(await tree.entries(area.nested, expected, true), { kind: "unreadable", path: area.nested });
    windows.entries = () => { throw new UserCanceled(); };
    await assert.rejects(() => tree.entries(area.nested, expected, true), UserCanceled);
});

test("a refused hidden-status observation prevents folder enumeration", async (context) => {
    const area = fixture(context);
    const windows = { local: () => true,
        hidden() { throw new OperationError("The native helper could not observe the folder."); },
        entries() { assert.fail("A refused folder cannot be enumerated."); } };
    const { tree } = localFilesystem(windows, null);
    const expected = await tree.inspect(area.nested);
    assert.deepEqual(await tree.entries(area.nested, expected, false), { kind: "unreadable", path: area.nested });
});

test("an oversized Windows listing refuses its own branch and keeps later sibling images", async (context) => {
    const { scratch } = fixture(context);
    const base = `${scratch}/scope`;
    const oversized = `${base}/a-oversized`;
    const sibling = `${base}/z-sibling`;
    for (const directory of [oversized, sibling]) { fs.mkdirSync(directory, { recursive: true }); }
    fs.writeFileSync(`${oversized}/omitted.png`, "fixture");
    fs.writeFileSync(`${sibling}/admitted.png`, "fixture");
    const windows = {
        local: () => true,
        hidden: () => false,
        entries(directory) {
            if (directory === oversized) { return { kind: "too-large" }; }
            return fs.readdirSync(directory).map((name) => ({ name, hidden: false }));
        }
    };
    const { tree } = localFilesystem(windows, null);
    const selection = await select(tree, base);
    assert.deepEqual(selection.rejected.map(({ path: file, code }) => [file, code]), [[oversized, "folder-too-large"]]);
    assert.deepEqual(selection.images.map(({ path: file }) => file), [`${sibling}/admitted.png`]);
});

test("folder enumeration preserves a structured failure from the native helper", async (context) => {
    const { root } = fixture(context);
    const base = new OperationError("Folder enumeration failed.");
    const structured = new OperationError(base.message, { issues: [{ code: "windows-platform", message: base.message }] });
    let failure = base;
    const helper = { local: () => true, entries() { throw failure; } };
    const { tree } = localFilesystem(helper, null);
    const selected = await tree.inspect(root);
    assert.deepEqual(await tree.entries(root, selected, true), { kind: "unreadable", path: root });
    failure = structured;
    await assert.rejects(() => tree.entries(root, selected, true), (error) => error === structured);
});

test("macOS does not transfer a listed symlink’s hidden facts to a replacement", { skip: host === "win32" }, async () => {
    using scratch = fs.mkdtempDisposableSync(path.join(os.tmpdir(), "iftp-listing-"));
    const base = fs.realpathSync.native(scratch.path);
    const link = `${base}/link`;
    fs.symlinkSync(`${base}/missing`, link);
    const requests = [];
    const helper = { request({ paths }) {
        requests.push(paths);
        return paths.map((file) => ({ package: false, alias: file === link, hidden: file === link }));
    } };
    const { tree } = localFilesystem(null, helper);
    assert.equal((await tree.inspect(link)).kind, "link");
    assert.deepEqual(requests, []);
    const listed = await tree.entries(base, await tree.inspect(base), true);
    assert.deepEqual(listed.names, ["link"]);
    assert.equal((await listed.inspect("link")).hidden, true);
    fs.unlinkSync(link);
    fs.symlinkSync(`${base}/also-missing`, link);
    const changed = await listed.inspect("link");
    assert.deepEqual(changed, "folder" in changed ? { folder: "changed", path: base } : { kind: "changed" });
    assert.ok(requests.some((paths) => paths.length === 1 && paths[0] === link));
});
