"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const { workspaceStore } = require("../../../src/engine/workspaces.js");
const { localFilesystem } = require("../../../src/engine/filesystem.js");
const { commandSession } = require("../../../src/engine/processes.js");
const { message } = require("../../../src/core/messages.js");

test("an active PDF writer refuses a second write and releases its guard only on settlement", { skip: process.platform === "win32" }, async (context) => {
    const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "iftp-pdf-workspace-")));
    context.after(() => fs.rmSync(home, { recursive: true, force: true }));
    const { HOME, XDG_STATE_HOME } = process.env;
    process.env.HOME = home;
    process.env.XDG_STATE_HOME = path.join(home, "state");
    const commands = commandSession();
    context.after(() => {
        if (HOME === undefined) { delete process.env.HOME; } else { process.env.HOME = HOME; }
        if (XDG_STATE_HOME === undefined) { delete process.env.XDG_STATE_HOME; } else { process.env.XDG_STATE_HOME = XDG_STATE_HOME; }
        commands.close();
    });
    const workspaces = await workspaceStore(localFilesystem(null, null), commands, null);
    const directory = await workspaces.create();
    const output = `${directory}/staged-1.pdf`;
    const pending = Promise.withResolvers();
    const first = workspaces.writePdf(output, () => pending.promise);
    try {
        assert.ok(fs.existsSync(`${directory}/pdf-in-flight`));
        assert.equal(workspaces.canReleaseFiles(output), false);
        await assert.rejects(workspaces.writePdf(`${directory}/staged-2.pdf`, () => assert.fail("Second writer started.")),
            { message: message("workspaceWriterMayBeActive") });
    } finally { pending.resolve("settled"); }
    assert.equal(await first, "settled");
    assert.equal(fs.existsSync(`${directory}/pdf-in-flight`), false);
    assert.equal(workspaces.canReleaseFiles(output), true);
    assert.equal(workspaces.removeWorkspace(directory).state, "removed");
});
