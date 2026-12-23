"use strict";
const { spawn } = require("node:child_process");
const { dirname } = require("node:path");
const { execPath } = require("node:process");
const { systemEnvironment } = require("./command-environment.js");

// Keep the process-group leader and control pipe alive until the engine has
// drained the actual command's output. Loss of the pipe also covers an engine
// exit that never runs its JavaScript handlers.
const HOST = `
const { spawn } = require("node:child_process");
function discardGroup() {
    if (process.platform === "win32") { process.exit(1); }
    process.kill(-process.pid, "SIGKILL");
}
function report(result) {
    if (!process.connected) { discardGroup(); return; }
    process.send(result, (error) => { if (error) { discardGroup(); } });
}
function reportDrained() {
    process.stdout.write("", () => {
        process.stderr.write("", () => report({ drained: true }));
    });
}
process.once("disconnect", discardGroup);
process.stdout.on("error", discardGroup);
process.stderr.on("error", discardGroup);
let command;
process.on("message", (request) => {
    if (request === "stop") {
        command?.kill("SIGKILL");
        return;
    }
    const { argv: [file, ...args], environment } = request;
    const cannotStart = (error) => report({ outcome: { status: null, signal: null, error: error.message, started: false,
        launchDiagnostic: { code: error.code, errno: error.errno } } });
    try { command = spawn(file, args, { stdio: ["ignore", "pipe", "pipe"], windowsHide: true,
        env: { ...environment, NODE_V8_COVERAGE: undefined } }); }
    catch (error) { cannotStart(error); reportDrained(); return; }
    command.stdout.pipe(process.stdout, { end: false });
    command.stderr.pipe(process.stderr, { end: false });
    command.once("exit", (status, signal) => report({ outcome: { status, signal } }));
    command.once("error", cannotStart);
    command.once("close", reportDrained);
});
`;

function commandHost(file) {
    return spawn(execPath, ["-e", HOST], { cwd: dirname(file), env: systemEnvironment(),
        detached: true, windowsHide: true, stdio: ["ignore", "pipe", "pipe", "ipc"] });
}

module.exports = { commandHost };
