"use strict";
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const { workspaceStore } = require("../../../src/engine/workspaces.js");
const { localFilesystem } = require("../../../src/engine/filesystem.js");
const { commandSession } = require("../../../src/engine/processes.js");
const { windowsNative } = require("../../../src/engine/platform/win32.js");
const POSIX = process.platform !== "win32";

function home(context) {
    const made = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "iftp-home-")));
    const saved = { HOME: process.env.HOME, XDG_STATE_HOME: process.env.XDG_STATE_HOME, LOCALAPPDATA: process.env.LOCALAPPDATA };
    Object.assign(process.env, { HOME: made, XDG_STATE_HOME: path.join(made, "state"), LOCALAPPDATA: path.join(made, "local") });
    context.after(() => {
        for (const [key, value] of Object.entries(saved)) { if (value === undefined) { delete process.env[key]; } else { process.env[key] = value; } }
        // Tests remove permissions from folders inside; give them back so the folder can be removed.
        if (POSIX) { spawnSync("chmod", ["-R", "u+rwx", made]); }
        fs.rmSync(made, { recursive: true, force: true });
    });
    return made;
}

// The platform's own helper, as production uses it: on Windows the store cannot work without one.
function nativeHelper(context, commands) {
    if (POSIX) { return null; }
    const helper = windowsNative(commands);
    context.after(() => helper.close());
    return helper;
}

function store(context, { files = localFilesystem(null, null), commands = commandSession(), windows = nativeHelper(context, commands) } = {}) {
    context.after(() => commands.close?.());
    return workspaceStore(files, commands, windows);
}
function endedPid() { return spawnSync(process.execPath, ["-e", "0"]).pid; }
module.exports = { home, store, endedPid, nativeHelper };
