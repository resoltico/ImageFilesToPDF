"use strict";
const { spawn } = require("node:child_process");
const { dirname } = require("node:path");
const { env, execPath } = require("node:process");

// Keep the process-group leader and control pipe alive until the engine has
// drained the actual command's output. Loss of the pipe also covers an engine
// exit that never runs its JavaScript handlers.
const HOST = `
const { closeSync } = require("node:fs");
const { spawn } = require("node:child_process");
function discardGroup() {
    if (process.platform !== "win32") {
        process.kill(-process.pid, "SIGKILL");
    }
}
function releaseOutput() {
    closeSync(1);
    closeSync(2);
}
function report(result) {
    if (process.connected) { process.send(result); }
}
process.once("disconnect", discardGroup);
process.once("message", ([file, ...args]) => {
    const command = spawn(file, args, { stdio: ["ignore", 1, 2], windowsHide: true });
    command.once("spawn", releaseOutput);
    command.once("exit", (status, signal) => report({ status, signal }));
    command.once("error", (error) => {
        releaseOutput();
        report({ status: null, signal: null, error: error.message });
    });
});
`;

function commandHost(file, overrides) {
    return spawn(execPath, ["-e", HOST], { cwd: dirname(file), env: { ...env, LC_ALL: "C", TZ: "UTC", ...overrides },
        detached: true, windowsHide: true, stdio: ["ignore", "pipe", "pipe", "ipc"] });
}

module.exports = { commandHost };
