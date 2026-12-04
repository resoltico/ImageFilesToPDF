"use strict";

const fs = require("node:fs");
const assert = require("node:assert/strict");
const { spawn } = require("node:child_process");
const { Buffer } = require("node:buffer");
const { constants } = require("node:os");
const path = require("node:path");
const { createInterface } = require("node:readline");
const { setInterval, clearInterval, setTimeout, clearTimeout } = require("node:timers");

function read(file) {
    try { return fs.readFileSync(file, "utf8").trim(); }
    catch { return undefined; }
}

function children(proc) {
    return fs.readdirSync(`${proc}/task`).flatMap((thread) => {
        const list = read(`${proc}/task/${thread}/children`);
        return list ? list.split(/\s+/u) : [];
    });
}

// Watch only the known test child and its children. The installed CLI gets
// the same arguments, input and timeout whether the observer is available.
function snapshot(pid) {
    const proc = `/proc/${pid}`;
    const status = read(`${proc}/status`);
    if (!status) { return undefined; }
    return {
        state: /^State:\s*(?<state>.+)$/mu.exec(status)?.groups.state,
        wait: read(`${proc}/wchan`),
        children: children(proc).map((child) => ({
            pid: child, name: read(`/proc/${child}/comm`), wait: read(`/proc/${child}/wchan`)
        }))
    };
}

function observe(getPid) {
    const began = Date.now();
    let state = null;
    const poll = setInterval(() => {
        const pid = getPid();
        if (process.platform === "linux" && pid) {
            try { state = snapshot(pid) ?? state; }
            catch {
                // The process can settle while /proc is being read.
            }
        }
    }, 1000).unref();
    return () => {
        clearInterval(poll);
        return { pid: getPid(), elapsedMs: Date.now() - began, lastChildState: state };
    };
}

function capture(stream, chunks, stop) {
    const limit = 1048576;
    let remaining = limit;
    stream.on("data", (chunk) => {
        chunks.push(chunk.subarray(0, remaining));
        remaining -= chunk.length;
        if (remaining < 0) {
            stream.removeAllListeners("data");
            stream.resume();
            stop(new Error("Child output exceeded the capture limit."));
        }
    });
}

function launch(command, args, settings, result) {
    if (process.platform !== "linux") {
        result.containment = { mode: "direct-child", limitation: "Detached descendants are not contained on this platform." };
        const child = spawn(command, args, settings);
        child.on("exit", (status, signal) => Object.assign(result, { status, signal }));
        return { child, pid: () => child.pid, terminate: (sig) => child.kill(sig), release: () => undefined };
    }

    result.containment = { mode: "linux-subreaper", verified: false };
    const supervisor = path.join(__dirname, "child-containment.py");
    const child = spawn("/usr/bin/python3", [supervisor, command, ...args],
        { ...settings, stdio: ["pipe", "pipe", "pipe", "pipe"] });
    const [, , , channel] = child.stdio;
    let pid = null;
    channel.on("error", (error) => { result.error ??= error; });
    createInterface({ input: channel }).on("line", (line) => {
        try {
            const { pid: started, error, status, terminated } = JSON.parse(line);
            if (started) { pid = started; }
            if (error) { result.error ??= new Error(error); }
            if (status !== undefined) {
                result.status = status < 0 ? null : status;
                result.signal = Object.keys(constants.signals).find((key) => constants.signals[key] === -status) ?? null;
                Object.assign(result.containment, { verified: true, terminated });
            }
        } catch (error) { result.error ??= error; }
    });
    return { child, pid: () => pid, terminate: (sig) => channel.write(sig === "SIGTERM" ? "term\n" : "kill\n"),
        release: () => channel.destroy() };
}

function runChild(command, args, { cwd, env, input, timeout, grace = 5000, readiness }) {
    const result = { status: null, signal: null, expired: false, escalated: false, drainExpired: false };
    const { child, pid, terminate, release } = launch(command, args, { cwd, env }, result);
    const observed = observe(pid);
    return new Promise((resolve) => {
        let deadline = null;
        let readinessPoll = null;
        let escalation = null;
        let drain = null;
        const stdout = [];
        const stderr = [];
        function settle() {
            clearTimeout(deadline);
            clearInterval(readinessPoll);
            clearTimeout(escalation);
            clearTimeout(drain);
            release();
            resolve({ ...result, ...observed(), stdout: Buffer.concat(stdout).toString("utf8"), stderr: Buffer.concat(stderr).toString("utf8") });
        }
        function kill(signal) {
            if (child.exitCode === null && child.signalCode === null && child.pid) { terminate(signal); }
        }
        function stop(error) {
            result.error ??= error;
            if (escalation) { return; }
            clearInterval(readinessPoll);
            kill("SIGTERM");
            escalation = setTimeout(() => {
                if (child.exitCode === null && child.signalCode === null && child.pid) {
                    result.escalated = true;
                    kill("SIGKILL");
                }
                // A tool descended from this child can still hold a pipe open.
                drain = setTimeout(() => {
                    result.drainExpired = true;
                    child.stdout.destroy();
                    child.stderr.destroy();
                    child.unref();
                    settle();
                }, result.containment.mode === "linux-subreaper" ? 6000 : 1000);
            }, grace);
        }
        capture(child.stdout, stdout, stop);
        capture(child.stderr, stderr, stop);
        const expire = () => { result.expired = true; stop(); };
        if (readiness) {
            deadline = setTimeout(() => stop(new Error("Child fixture did not become ready before its startup deadline.")), readiness.timeout);
            readinessPoll = setInterval(() => {
                if (!fs.existsSync(readiness.file)) { return; }
                clearInterval(readinessPoll);
                clearTimeout(deadline);
                deadline = setTimeout(expire, timeout);
            }, 25);
        } else {
            deadline = setTimeout(expire, timeout);
        }
        child.on("error", (error) => { result.error ??= error; });
        child.stdin.on("error", (error) => {
            if (error.code !== "EPIPE" && !result.expired) { stop(error); }
        });
        child.once("close", settle);
        child.stdin.end(input);
    });
}

function filesIn(directory) {
    try {
        return fs.readdirSync(directory, { withFileTypes: true })
            .map((entry) => ({ name: entry.name, kind: entry.isDirectory() ? "directory" : "entry" }));
    } catch (error) { return { observation: error.message }; }
}

function failure(result, { context, cwd, files = cwd }) {
    return JSON.stringify({
        context, cwd, elapsedMs: result.elapsedMs, lastChildState: result.lastChildState, pid: result.pid,
        code: result.status, signal: result.signal, errorCode: result.error?.code,
        expired: result.expired, escalated: result.escalated, drainExpired: result.drainExpired, error: result.error?.message,
        containment: result.containment,
        stdout: result.stdout, stderr: result.stderr, files: filesIn(files)
    }, null, 2);
}

function assertCompleted(result, diagnostics) {
    const { containment } = result;
    const cleanupFault = containment.mode === "linux-subreaper" && (!containment.verified || containment.terminated > 0);
    if (result.expired || result.error || result.signal || result.drainExpired || cleanupFault) {
        assert.fail(failure(result, diagnostics));
    }
}

module.exports = { runChild, assertCompleted, failure };
