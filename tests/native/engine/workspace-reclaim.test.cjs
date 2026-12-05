"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const { spawnSync } = require("node:child_process");
const { localFilesystem } = require("../../../src/engine/filesystem.js");
const { workspaceStore } = require("../../../src/engine/workspaces.js");
const { commandSession } = require("../../../src/engine/processes.js");

function replaceDuringRecheck(context, directory) {
    const { lstatSync } = fs;
    let observations = 0;
    return context.mock.method(fs, "lstatSync", (target, ...args) => {
        if (target === directory && (observations += 1) === 2) {
            fs.renameSync(directory, `${directory}-previous`);
            fs.mkdirSync(directory, { mode: 0o700 });
            fs.writeFileSync(`${directory}/new-owner`, "unchanged");
        }
        return lstatSync(target, ...args);
    });
}

async function expiredWorkspace(storage) {
    const directory = await storage.create();
    const ownerFile = `${directory}/owner.json`;
    const owner = JSON.parse(fs.readFileSync(ownerFile, "utf8"));
    const { pid } = spawnSync(process.execPath, ["-e", "0"]);
    fs.writeFileSync(ownerFile, JSON.stringify({ ...owner, pid }));
    return directory;
}

test("reclamation preserves a replacement workspace and leaves corrupt ownership records alone", {
    skip: process.platform === "win32"
}, async (context) => {
    using scratch = fs.mkdtempDisposableSync(path.join(os.tmpdir(), "iftp-reclamation-"));
    const home = fs.realpathSync.native(scratch.path);
    const { env } = process;
    context.mock.method(os, "homedir", () => home);
    const previousState = env.XDG_STATE_HOME;
    env.XDG_STATE_HOME = path.join(home, "state");
    const commands = commandSession();
    try {
        const storage = await workspaceStore(localFilesystem(), commands, null);
        const corrupt = await storage.create();
        fs.writeFileSync(`${corrupt}/owner.json`, "not json");
        const changed = await expiredWorkspace(storage);
        const race = replaceDuringRecheck(context, changed);
        try { await storage.reclaim(); }
        finally { race.mock.restore(); }
        assert.equal(fs.readFileSync(`${changed}/new-owner`, "utf8"), "unchanged");
        assert.ok(fs.existsSync(`${changed}-previous`));
        assert.equal(fs.readFileSync(`${corrupt}/owner.json`, "utf8"), "not json");
    } finally {
        if (previousState === undefined) { delete env.XDG_STATE_HOME; }
        else { env.XDG_STATE_HOME = previousState; }
        await commands.close();
    }
});
