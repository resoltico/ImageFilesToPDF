"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const childProcess = require("node:child_process");
const { setTimeout: delay } = require("node:timers/promises");
const test = require("node:test");

const WINDOWS = process.platform === "win32";

function freshCommands() {
    const file = require.resolve("../../../src/engine/processes.js");
    delete require.cache[file];
    delete require.cache[require.resolve("../../../src/engine/command-host.js")];
    return require("../../../src/engine/processes.js").commandSession();
}

async function stopActiveWriter() {
    using scratch = fs.mkdtempDisposableSync(path.join(os.tmpdir(), "iftp-stop-settlement-"));
    const ready = path.join(scratch.path, "writer");
    const commands = freshCommands();
    try {
        const response = commands.request([process.execPath, "-e",
            "require('node:fs').writeFileSync(process.argv[1], 'active'); setInterval(() => {}, 1000);", ready]);
        for (let attempt = 0; attempt < 200 && !fs.existsSync(ready); attempt += 1) { await delay(25); }
        assert.ok(fs.existsSync(ready), "The writer must actually start before Stop.");
        commands.requestStop();
        return await response;
    } finally { await commands.close(); }
}

test("Stop lets the POSIX host confirm the active writer was reaped and both pipes closed", { skip: WINDOWS }, async () => {
    const result = await stopActiveWriter();
    assert.deepEqual([result.cause, result.signal, result.settlement], ["canceled", "SIGKILL", "settled"]);
});

test("a failed IPC Stop uses group termination and keeps settlement uncertain", { skip: WINDOWS }, async (context) => {
    const { spawn } = childProcess;
    context.mock.method(childProcess, "spawn", (...args) => {
        const child = spawn(...args);
        const { send: originalSend } = child;
        child.send = function send(request, ...options) {
            if (request === "stop") {
                process.nextTick(options[0], new Error("Stop message could not be sent."));
                return false;
            }
            return originalSend.call(this, request, ...options);
        };
        return child;
    });
    const result = await stopActiveWriter();
    assert.deepEqual([result.cause, result.settlement], ["canceled", "uncertain"]);
});
