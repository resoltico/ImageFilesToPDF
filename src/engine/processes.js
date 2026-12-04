"use strict";
const { message: wording } = require("../core/messages.js");
const { Buffer } = require("node:buffer");
const { spawn } = require("node:child_process");
const { dirname } = require("node:path");
const { setTimeout, clearTimeout } = require("node:timers");
const { platform, env } = require("node:process");
const { IssueError, OperationError, UserCanceled } = require("../core/errors.js");

const CHILD_LIMIT_MS = 900000;
const DRAIN_LIMIT_MS = 1000;
const OUTPUT_LIMIT = 8388608;
const WINDOWS_UNITS = 32766;
const POSIX_BYTES = 122880;
const WINDOWS_ESCAPE_FACTOR = 2;
const WINDOWS_ARGUMENT_PADDING = 3;

function fits(argv) {
    // Every Windows unit could need doubling under libuv's quoting rules.
    // Allow quotes, separators and the terminating NUL independently.
    if (platform === "win32") { return argv.reduce((sum, arg) => sum + WINDOWS_ESCAPE_FACTOR * arg.length + WINDOWS_ARGUMENT_PADDING, 0) <= WINDOWS_UNITS; }
    return argv.reduce((sum, arg) => sum + Buffer.byteLength(arg) + 1, 0) <= POSIX_BYTES;
}

function captureOutput(child, terminate) {
    const stderr = [], stdout = [];
    let bytes = 0;
    function collect(target, data) {
        bytes += data.length;
        if (bytes > OUTPUT_LIMIT) { terminate("The native command exceeded its output limit."); }
        else { target.push(data); }
    }
    child.stdout.on("data", (data) => collect(stdout, data));
    child.stderr.on("data", (data) => collect(stderr, data));
    return () => ({ stdout: Buffer.concat(stdout).toString("utf8"), stderr: Buffer.concat(stderr).toString("utf8") });
}

function settleChild(child, resolve) {
    let deadline = null;
    let drain = null;
    let error = "";
    let forced = false;
    let output = null;
    const complete = (status, signal) => {
        clearTimeout(deadline);
        clearTimeout(drain);
        resolve({ status, signal, error, settlement: forced ? "uncertain" : "settled", ...output() });
    };
    function abandonOutput(reason) {
        forced = true;
        error ||= reason;
        child.stdout.destroy();
        child.stderr.destroy();
        child.unref();
        complete(child.exitCode, child.signalCode);
    }
    function terminate(reason) {
        if (forced) { return; }
        forced = true;
        error ||= reason;
        child.kill("SIGKILL");
        drain ??= setTimeout(() => abandonOutput(reason), DRAIN_LIMIT_MS);
    }
    function exited() {
        clearTimeout(deadline);
        drain ??= setTimeout(() => abandonOutput("The native command did not drain its output."), DRAIN_LIMIT_MS);
    }
    output = captureOutput(child, terminate);
    deadline = setTimeout(() => terminate("The native command timed out."), CHILD_LIMIT_MS);
    child.on("error", (cause) => { error ||= cause.message; });
    child.once("exit", exited);
    child.once("close", complete);
}

function runChild(argv, options) {
    return new Promise((resolve) => {
        const [file, ...args] = argv;
        const child = spawn(file, args, {
            cwd: dirname(file), env: { ...env, LC_ALL: "C", TZ: "UTC", ...options.env },
            detached: options.detached ?? true, windowsHide: true, stdio: ["ignore", "pipe", "pipe"]
        });
        settleChild(child, resolve);
    });
}

function commandSession() {
    const stop = new AbortController();
    function requestStop() { stop.abort(); }
    process.on("SIGINT", requestStop);
    if (platform !== "win32") { process.on("SIGTERM", requestStop); }
    return {
        stopped: () => stop.signal.aborted,
        signal: stop.signal,
        requestStop,
        fits,
        request(argv, options = {}) {
            if (!fits(argv)) { throw new OperationError(wording("commandArgumentBudgetExceeded")); }
            return runChild(argv, options);
        },
        checkpoint() { if (stop.signal.aborted) { throw new UserCanceled(); } },
        close() {
            process.off("SIGINT", requestStop);
            if (platform !== "win32") { process.off("SIGTERM", requestStop); }
        }
    };
}

function commandOutput(result, argv, label, readOnly = false) {
    if (result.status === 0 && !result.error) { return result.stdout; }
    const detail = result.error || result.stderr || result.stdout || String(result.signal ?? result.status);
    const ErrorKind = result.settlement === "uncertain" && !readOnly ? IssueError : OperationError;
    throw new ErrorKind(wording("nativeCommandFailedForOperation", { label }), { command: JSON.stringify(argv), params: { label }, diagnostic: { message: detail.trim(), ...(result.settlement === "uncertain" ? { settlement: result.settlement } : {}) } });
}

module.exports = { commandSession, commandOutput };
