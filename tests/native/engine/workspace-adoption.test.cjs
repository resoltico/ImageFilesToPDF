"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const { randomUUID } = require("node:crypto");
const { localFilesystem } = require("../../../src/engine/filesystem.js");
const { workspaceStore } = require("../../../src/engine/workspaces.js");

async function fixture(context) {
    const home = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "iftp-adoption-")));
    const paths = { HOME: home, LOCALAPPDATA: home, XDG_STATE_HOME: home, XDG_CONFIG_HOME: home };
    const previous = Object.fromEntries(Object.keys(paths).map((key) => [key, process.env[key]]));
    Object.assign(process.env, paths);
    context.after(() => {
        for (const [key, value] of Object.entries(previous)) {
            if (value === undefined) { delete process.env[key]; } else { process.env[key] = value; }
        }
        fs.rmSync(home, { recursive: true, force: true });
    });
    let observe = () => "current-start";
    const windows = { local: () => true, privateDirectory: (file) => fs.mkdirSync(file, { mode: 0o700 }),
        startTime: () => observe(), downloads: () => null };
    const store = await workspaceStore(localFilesystem(), {}, windows);
    const directory = await store.create();
    const ownerFile = `${directory}/owner.json`;
    const owner = JSON.parse(fs.readFileSync(ownerFile, "utf8"));
    fs.writeFileSync(ownerFile, JSON.stringify({ ...owner, started: "ended-start" }));
    const root = path.dirname(directory).replaceAll("\\", "/");
    function retain() {
        const journal = { version: 1, file: "staged-0.pdf", intended: path.join(home, "out.pdf"), pages: 1, claim: null, staging: [] };
        fs.writeFileSync(`${directory}/retain`, JSON.stringify(journal));
        return journal;
    }
    return { store, directory, root, retain, observeWith(action) { observe = action; } };
}

test("a stale adopter name with a reused process ID does not block adoption", async (context) => {
    const { store, directory, root } = await fixture(context);
    const earlier = `${root}/adopt-${process.pid}-${"0".repeat(64)}-${randomUUID()}`;
    fs.renameSync(directory, earlier);
    await store.reclaim(() => assert.fail("An idle workspace has no recovery handler."));
    assert.deepEqual(fs.readdirSync(root), []);
});

test("adoption leaves the earlier directory alone if the new owner's start time is unavailable", async (context) => {
    const { store, observeWith, directory } = await fixture(context);
    let observations = 0;
    observeWith(() => (observations += 1) === 1 ? "other-start" : undefined);
    assert.deepEqual(await store.reclaim(), []);
    assert.ok(fs.existsSync(directory));
});

test("adoption refuses a workspace replaced immediately before or after its rename", async (context) => {
    const first = await fixture(context);
    let observations = 0;
    const displaced = `${first.root}/displaced`;
    first.observeWith(() => {
        observations += 1;
        if (observations === 2) {
            fs.renameSync(first.directory, displaced);
            fs.mkdirSync(first.directory, { mode: 0o700 });
        }
        return "still-running";
    });
    await first.store.reclaim();
    assert.ok(fs.existsSync(`${displaced}/owner.json`));

    const second = await fixture(context);
    const { renameSync } = fs;
    context.mock.method(fs, "renameSync", (from, to) => {
        renameSync(from, to);
        if (from === second.directory) {
            renameSync(to, `${second.root}/original`);
            fs.mkdirSync(to, { mode: 0o700 });
        }
    });
    assert.deepEqual(await second.store.reclaim(), []);
    assert.ok(fs.existsSync(`${second.root}/original/owner.json`));
    assert.equal(fs.readdirSync(second.root).filter((name) => name.startsWith("adopt-")).length, 1);
});

test("an active adopter retains an unconfirmed candidate", async (context) => {
    const { store, root, retain } = await fixture(context);
    const expected = retain();
    const available = { kind: "inspect-later" };
    const result = await store.reclaim((directory, journal) => {
        assert.match(path.basename(directory), /^adopt-/u);
        assert.deepEqual(journal, expected);
        return { release: false, diagnostics: [available] };
    });
    assert.deepEqual(result, [available]);
    assert.ok(fs.existsSync(`${root}/${fs.readdirSync(root)[0]}/retain`));
});

test("an unexpected journal read fault is visible and prevents adoption", async (context) => {
    const { store, directory, retain } = await fixture(context);
    retain();
    const { readFileSync } = fs;
    const fault = new TypeError("Unexpected read failure.");
    context.mock.method(fs, "readFileSync", (file, ...args) => {
        if (file === `${directory}/retain`) { throw fault; }
        return readFileSync(file, ...args);
    });
    await assert.rejects(() => store.reclaim(), fault);
    assert.ok(fs.existsSync(directory));
});

test("adoption refuses to release a workspace replaced inside the recovery callback", async (context) => {
    const { store, root, retain } = await fixture(context);
    retain();
    const displaced = `${root}/moved`;
    assert.deepEqual(await store.reclaim((directory) => {
        fs.renameSync(directory, displaced);
        fs.mkdirSync(directory, { mode: 0o700 });
        return { release: true, diagnostics: [] };
    }), []);
    assert.ok(fs.existsSync(`${displaced}/retain`));
    assert.equal(fs.readdirSync(root).filter((name) => name.startsWith("adopt-")).length, 1);
});

test("publication cannot be journaled before a workspace is selected", async (context) => {
    const { store, directory } = await fixture(context);
    assert.equal(store.removeWorkspace(directory).state, "removed");
    assert.throws(() => store.rememberClaim("result.pdf"), /workspace.*ownership/iu);
});
