"use strict";
const { message: wording } = require("../core/messages.js");
const { Buffer } = require("node:buffer");
const { setTimeout, clearTimeout } = require("node:timers");
const { platform, kill } = require("node:process");
const { IssueError, OperationError, UserCanceled } = require("../core/errors.js");
const { commandHost } = require("./command-host.js");
const { systemEnvironment, toolEnvironment } = require("./command-environment.js");
const { MAC_PS } = require("../core/system-executables.js");
const { windowsNative } = require("./platform/win32.js");
const { windowsPlatformProblem } = require("../core/setup.js");
const { ISSUE } = require("../core/outcomes.js");

const DEFAULT_COMMAND_BUDGET_MS = 30000;
const DRAIN_LIMIT_MS = 1000;
// A clean exit can precede pipe closure on a busy host; termination keeps the shorter limit.
const EXIT_DRAIN_LIMIT_MS = 5000;
const OUTPUT_LIMIT = 8388608;
const WINDOWS_UNITS = 32766;
const POSIX_BYTES = 122880;
const WINDOWS_ESCAPE_FACTOR = 2;
const WINDOWS_ARGUMENT_PADDING = 3;
// CreateProcess can succeed before the Windows loader discovers a missing DLL.
const STATUS_DLL_NOT_FOUND = 0xC0000135;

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

function terminateTree(child, windows, fail) {
    if (!child.pid) { child.kill("SIGKILL"); return; }
    if (windows) {
        windows.releaseCommand(child.pid).catch((error) => { fail(error); child.kill("SIGKILL"); });
    } else {
        try { kill(-child.pid, "SIGKILL"); }
        catch (error) {
            if (error.code !== "ESRCH") { fail(error); child.kill("SIGKILL"); }
        }
    }
}

function stopNative(child, windows, cause, hardStop) {
    // A live POSIX host can reap the direct writer and acknowledge drained pipes.
    if (cause === "canceled" && !windows) {
        child.send("stop", (failure) => { if (failure) { hardStop(); } });
    } else { hardStop(); }
}

function commandStartup(child, windows, outcome) {
    const missingDll = windows && outcome.status === STATUS_DLL_NOT_FOUND;
    const notStarted = missingDll || outcome.started === false || (!child.pid && outcome.status < 0);
    return { ...(notStarted ? { started: false } : {}),
        ...(missingDll ? { launchProblem: "missing-dll" } : {}),
        ...(outcome.launchDiagnostic ? { launchDiagnostic: outcome.launchDiagnostic } : {}) };
}

function settleChild(child, { stop, timeoutMs, windows }, resolve) {
    let abortListener = null, deadline = null, drain = null, output = null;
    let cause = null, error = "";
    let stopping = false, uncertain = false;
    let released = false, reported = null;
    function recordError(failure) {
        error ||= failure.message;
        if (!child.pid && failure.code) {
            reported = { status: null, signal: null, started: false, launchDiagnostic: { code: failure.code, errno: failure.errno } };
        }
    }
    function release() {
        if (released) { return; }
        released = true;
        terminateTree(child, windows, (failure) => {
            uncertain = true;
            recordError(failure);
        });
    }
    const complete = (status, signal) => {
        clearTimeout(deadline);
        clearTimeout(drain);
        stop.removeEventListener("abort", abortListener);
        const outcome = reported ?? { status, signal };
        resolve({ status: outcome.status, signal: outcome.signal, error: error || outcome.error || "",
            settlement: uncertain ? "uncertain" : "settled", ...output(), ...commandStartup(child, windows, outcome),
            ...(cause ? { cause } : {}) });
    };
    function abandonOutput(reason) {
        uncertain = true;
        error ||= reason;
        child.stdout.destroy();
        child.stderr.destroy();
        child.unref();
        complete(child.exitCode, child.signalCode);
    }
    function hardStop() { uncertain = true; release(); }
    function terminate(reason, failure = null) {
        if (stopping) { return; }
        stopping = true;
        error ||= reason;
        cause = failure;
        stopNative(child, windows, cause, hardStop);
        drain ??= setTimeout(() => { hardStop(); abandonOutput(reason); }, DRAIN_LIMIT_MS);
    }
    function exited() {
        clearTimeout(deadline);
        drain ??= setTimeout(() => {
            release();
            abandonOutput("The native command did not drain its output.");
        }, EXIT_DRAIN_LIMIT_MS);
    }
    function startDeadline() { deadline = setTimeout(() => terminate("The native command timed out.", "timeout"), timeoutMs); }
    if (!windows) { startDeadline(); }
    abortListener = () => terminate("The native command was stopped.", "canceled");
    output = captureOutput(child, terminate);
    child.on("error", recordError);
    child.on("message", (event) => {
        if (event.drained) { release(); }
        else { reported = event.outcome; exited(); }
    });
    child.once("exit", () => {
        if (!released && child.pid) {
            uncertain = true;
            release();
        }
        exited();
    });
    child.once("close", complete);
    stop.addEventListener("abort", abortListener, { once: true });
    return {
        terminate,
        start(argv, environment) {
            if (stopping || !child.connected) { return; }
            // Windows registration can initialize the platform helper before the tool can run.
            if (windows) { startDeadline(); }
            child.send({ argv, environment });
        }
    };
}

function runChild(argv, options, stop, windows) {
    return new Promise((resolve, reject) => {
        const environment = platform === "darwin" && argv[0] === MAC_PS ? systemEnvironment() : toolEnvironment(options.env);
        const child = commandHost(argv[0]);
        let platformFailure = null;
        const { terminate, start } = settleChild(child, { stop, timeoutMs: options.timeoutMs ?? DEFAULT_COMMAND_BUDGET_MS, windows },
            (result) => platformFailure ? reject(platformFailure) : resolve(result));
        if (!child.pid) { return; }
        if (windows) {
            windows.protectCommand(child.pid).then(() => start(argv, environment), (error) => {
                platformFailure = error.issues?.length ? error : windowsPlatformProblem(error.diagnostic ?? { message: error.message });
                if (stop.aborted) { platformFailure = new UserCanceled(); }
                child.kill("SIGKILL");
                terminate(error.message);
            });
        } else { start(argv, environment); }
    });
}

const STOP_SIGNALS = ["SIGINT", "SIGHUP", ...(platform === "win32" ? ["SIGBREAK"] : ["SIGTERM", "SIGQUIT"])];

function commandSession() {
    const stop = new AbortController();
    let windows = null;
    function requestStop() { stop.abort(); }
    STOP_SIGNALS.forEach((signal) => process.on(signal, requestStop));
    const session = {
        stopped: () => stop.signal.aborted,
        signal: stop.signal,
        get windows() { return platform === "win32" ? (windows ??= windowsNative(session)) : null; },
        requestStop,
        fits,
        request(argv, options = {}) {
            if (!fits(argv)) { throw new OperationError(wording("commandArgumentBudgetExceeded")); }
            if (stop.signal.aborted) { throw new UserCanceled(); }
            const platformHelper = session.windows;
            platformHelper?.checkSetup();
            return runChild(argv, options, stop.signal, platformHelper);
        },
        checkpoint() { if (stop.signal.aborted) { throw new UserCanceled(); } },
        async close() {
            try {
                requestStop();
                STOP_SIGNALS.forEach((signal) => process.off(signal, requestStop));
            } finally { await windows?.close(); }
        }
    };
    return session;
}

function commandOutput(result, argv, label, readOnly = false) {
    if (result.cause === "canceled") { throw new UserCanceled(); }
    if (result.status === 0 && !result.error) { return result.stdout; }
    const detail = result.error || result.stderr || result.stdout || String(result.signal ?? result.status);
    const ErrorKind = result.settlement === "uncertain" && !readOnly ? IssueError : OperationError;
    const timeout = result.cause === "timeout";
    const exited = !result.error && result.settlement === "settled" && Number.isInteger(result.status);
    const text = wording(timeout ? "nativeCommandTimedOut" : "nativeCommandFailedForOperation", { label });
    throw new ErrorKind(text, { command: JSON.stringify(argv), params: { label },
        ...(timeout ? { evidence: ISSUE.nativeTimeout } : {}),
        diagnostic: { message: detail.trim(), ...(exited ? { status: result.status } : {}),
            ...(result.settlement === "uncertain" ? { settlement: result.settlement } : {}) } });
}

module.exports = { commandSession, commandOutput };
