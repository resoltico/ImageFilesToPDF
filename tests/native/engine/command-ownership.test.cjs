"use strict";

const assert = require("node:assert/strict");
const { EventEmitter, once } = require("node:events");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const process = require("node:process");
const { PassThrough } = require("node:stream");
const test = require("node:test");
const { setImmediate } = require("node:timers");
const { setTimeout: delay } = require("node:timers/promises");
const host = require("../../../src/engine/command-host.js");
const win32 = require("../../../src/engine/platform/win32.js");
const { UserCanceled } = require("../../../src/core/errors.js");
const { windowsPlatformProblem } = require("../../../src/core/setup.js");

const { inspectModule } = require("../../unit/ports/inspect-module.cjs");

const WIN = process.platform === "win32";
const argv = [process.execPath, "-e", ""];
const acknowledged = () => Promise.resolve();

function command(context, { windows, signal } = {}) {
    const child = Object.assign(new EventEmitter(), { pid: 321, connected: true, stdout: new PassThrough(), stderr: new PassThrough() });
    const close = () => {
        child.connected = false;
        setImmediate(() => { child.emit("exit", 1, null); child.emit("close", 1, null); });
    };
    child.kill = context.mock.fn(close);
    child.send = context.mock.fn();
    const launch = context.mock.method(host, "commandHost", () => child);
    if (windows) { context.mock.method(win32, "windowsNative", () => ({ checkSetup: () => undefined, ...windows, close: acknowledged })); }
    if (signal) { context.mock.method(process, "kill", signal); }
    delete require.cache[require.resolve("../../../src/engine/processes.js")];
    return { child, close, launch, commands: require("../../../src/engine/processes.js").commandSession() };
}

test("a POSIX group signal failure leaves settlement uncertain", { skip: WIN }, async (context) => {
    const fail = () => { throw Object.assign(new Error("Group signal failed."), { code: "EPERM" }); };
    const { child, commands } = command(context, { signal: fail });
    try {
        const result = commands.request(argv);
        child.emit("message", { outcome: { status: 0, signal: null } });
        child.emit("message", { drained: true });
        const outcome = await result;
        assert.equal(outcome.settlement, "uncertain");
        assert.equal(outcome.error, "Group signal failed.");
        assert.equal(child.kill.mock.callCount(), 1);
    } finally { await commands.close(); }
});

test("a POSIX group already gone does not turn a finished command into a failure", { skip: WIN }, async (context) => {
    const gone = () => { throw Object.assign(new Error("Process group is gone."), { code: "ESRCH" }); };
    const { child, close, commands } = command(context, { signal: gone });
    try {
        const result = commands.request(argv);
        child.emit("message", { outcome: { status: 0, signal: null } });
        child.emit("message", { drained: true });
        close();
        const outcome = await result;
        assert.equal(outcome.settlement, "settled");
        assert.equal(outcome.error, "");
        assert.equal(child.kill.mock.callCount(), 0);
    } finally { await commands.close(); }
});

test("the native command execution budget starts after Windows job registration", async (context) => {
    context.mock.timers.enable({ apis: ["setTimeout"] });
    const registration = Promise.withResolvers();
    const child = Object.assign(new EventEmitter(), { pid: 321, connected: true, stdout: new PassThrough(), stderr: new PassThrough(),
        send: context.mock.fn() });
    context.mock.method(host, "commandHost", () => child);
    const windows = { protectCommand: () => registration.promise, releaseCommand: context.mock.fn(acknowledged) };
    const { runChild } = inspectModule(require.resolve("../../../src/engine/processes.js"), ["runChild"]);

    const result = runChild(argv, { timeoutMs: 15 }, new AbortController().signal, windows);
    try {
        context.mock.timers.tick(16);
        assert.equal(child.send.mock.callCount(), 0);
        assert.equal(windows.releaseCommand.mock.callCount(), 0, "job registration consumed the command budget");
        registration.resolve();
        await Promise.resolve();
        assert.equal(child.send.mock.callCount(), 1);
        context.mock.timers.tick(14);
        assert.equal(windows.releaseCommand.mock.callCount(), 0);
        context.mock.timers.tick(1);
        assert.equal(windows.releaseCommand.mock.callCount(), 1);
    } finally {
        registration.resolve();
        child.emit("close", null, "SIGKILL");
    }
    assert.equal((await result).cause, "timeout");
});

test("a Windows setup refusal prevents the child command host from starting", { skip: !WIN }, async (context) => {
    const refused = new Error("Windows configuration refused.");
    const windows = { checkSetup() { throw refused; } };
    const { launch, commands } = command(context, { windows });
    try {
        assert.throws(() => commands.request(argv), (error) => error === refused);
        assert.equal(launch.mock.callCount(), 0);
    } finally { await commands.close(); }
});

test("a Windows process is never sent arguments when job protection fails", { skip: !WIN }, async (context) => {
    const windows = { protectCommand: () => Promise.reject(new Error("Cannot assign the command job.")), releaseCommand: acknowledged };
    const { child, commands } = command(context, { windows });
    try {
        await assert.rejects(() => commands.request(argv), ({ issues: [issue] }) =>
            issue.code === "windows-platform" && issue.diagnostic.message === "Cannot assign the command job.");
        assert.equal(child.send.mock.callCount(), 0);
    } finally { await commands.close(); }
});

test("Windows job protection keeps the structured failure unless Stop intervenes", { skip: !WIN }, async (context) => {
    const registration = Promise.withResolvers();
    const refused = windowsPlatformProblem({ code: 5, message: "Job registration was denied." });
    const windows = { protectCommand: () => registration.promise, releaseCommand: acknowledged };
    const { child, commands } = command(context, { windows });
    try {
        const request = commands.request(argv);
        registration.reject(refused);
        await assert.rejects(request, (error) => error === refused);
        assert.equal(child.send.mock.callCount(), 0);
    } finally { await commands.close(); }
});

test("Stop takes precedence over a delayed Windows job protection failure", { skip: !WIN }, async (context) => {
    const registration = Promise.withResolvers();
    const unstructured = Object.assign(new Error("Job registration failed."), { diagnostic: { code: 5, message: "Denied." } });
    const windows = { protectCommand: () => registration.promise, releaseCommand: acknowledged };
    const { child, commands } = command(context, { windows });
    try {
        const request = commands.request(argv);
        commands.requestStop();
        registration.reject(unstructured);
        await assert.rejects(request, UserCanceled);
        assert.equal(child.send.mock.callCount(), 0);
    } finally { await commands.close(); }
});

test("Windows reports missing DLLs as launch failures", { skip: !WIN }, async (context) => {
    const windows = { protectCommand: acknowledged, releaseCommand: acknowledged };
    const { child, close, commands } = command(context, { windows });
    try {
        const pending = commands.request(argv);
        await Promise.resolve();
        child.emit("message", { outcome: { status: 0xC0000135, signal: null } });
        child.emit("message", { drained: true });
        close();
        const outcome = await pending;
        assert.equal(outcome.status, 0xC0000135);
        assert.equal(outcome.started, false);
    } finally { await commands.close(); }
});

test("a Windows job release failure leaves settlement uncertain", { skip: !WIN }, async (context) => {
    const windows = { protectCommand: acknowledged, releaseCommand: () => Promise.reject(new Error("Cannot release the command job.")) };
    const { child, commands } = command(context, { windows });
    try {
        const result = commands.request(argv);
        await Promise.resolve();
        assert.equal(child.send.mock.callCount(), 1);
        child.emit("message", { outcome: { status: 0, signal: null } });
        child.emit("message", { drained: true });
        const outcome = await result;
        assert.equal(outcome.error, "Cannot release the command job.");
        assert.equal(outcome.settlement, "uncertain");
        assert.equal(child.kill.mock.callCount(), 1);
    } finally { await commands.close(); }
});

test("Stop during Windows job registration prevents a delayed command start", { skip: !WIN }, async (context) => {
    const ready = Promise.withResolvers();
    const released = Promise.withResolvers();
    const windows = { protectCommand: () => ready.promise, releaseCommand: () => ready.promise.then(released.resolve) };
    const { child, close, commands } = command(context, { windows });
    try {
        const result = commands.request(argv);
        commands.requestStop();
        ready.resolve();
        await released.promise;
        close();
        assert.equal((await result).cause, "canceled");
        assert.equal(child.send.mock.callCount(), 0);
    } finally { await commands.close(); }
});

test("a Windows launcher that disconnects during registration never receives arguments", { skip: !WIN }, async (context) => {
    const ready = Promise.withResolvers();
    const windows = { protectCommand: () => ready.promise, releaseCommand: acknowledged };
    const { child, close, commands } = command(context, { windows });
    try {
        const result = commands.request(argv);
        close();
        ready.resolve();
        assert.equal((await result).settlement, "uncertain");
        assert.equal(child.send.mock.callCount(), 0);
    } finally { await commands.close(); }
});

test("a killed command with no close acknowledgement retains its original failure", async (context) => {
    context.mock.timers.enable({ apis: ["setTimeout"] });
    const releaseCommand = context.mock.fn(acknowledged);
    const windows = WIN ? { protectCommand: acknowledged, releaseCommand } : undefined;
    const { commands, child } = command(context, { windows });
    Object.assign(child, { exitCode: null, signalCode: null });
    child.kill = context.mock.fn(() => true);
    child.unref = context.mock.fn();
    if (!WIN) { delete child.pid; }

    try {
        const response = commands.request(argv, { timeoutMs: 2000 });
        if (WIN) { await Promise.resolve(); }
        child.stderr.write("prior evidence");
        context.mock.timers.tick(2000);
        const ended = WIN ? releaseCommand : child.kill;
        assert.deepEqual(ended.mock.calls.map(({ arguments: args }) => args), [WIN ? [child.pid] : ["SIGKILL"]]);
        assert.equal(child.stdout.destroyed, false);
        context.mock.timers.tick(999);
        assert.equal(child.stderr.destroyed, false);
        context.mock.timers.tick(1);
        assert.deepEqual(await response, { status: null, signal: null, error: "The native command timed out.",
            cause: "timeout", settlement: "uncertain", stdout: "", stderr: "prior evidence" });
        assert.ok(child.stdout.destroyed && child.stderr.destroyed);
        assert.equal(child.unref.mock.callCount(), 1);
    } finally { await commands.close(); }
});

function stopFixture(pid) {
    try { process.kill(pid, "SIGKILL"); }
    catch (error) { if (error.code !== "ESRCH") { throw error; } }
}

test("a broken POSIX output pipe kills the command group while IPC remains open", { skip: WIN, timeout: 10000 }, async () => {
    using scratch = fs.mkdtempDisposableSync(path.join(os.tmpdir(), "iftp-closed-command-output-"));
    const pulse = path.join(scratch.path, "pulse"), ready = path.join(scratch.path, "ready");
    const launcher = host.commandHost(process.execPath);
    const ended = once(launcher, "close");
    launcher.stderr.resume();
    launcher.send({ environment: {}, argv: [process.execPath, "-e", `
        const fs = require("node:fs");
        const ready = process.argv[1];
        fs.writeFileSync(ready + ".new", String(process.pid));
        fs.renameSync(ready + ".new", ready);
        setInterval(() => {
            if (fs.existsSync(process.argv[2])) { process.stdout.write("fixture output"); }
        }, 20);
    `, ready, pulse] });
    let childPid = null;
    let groupStopped = false;
    try {
        for (let attempt = 0; attempt < 100 && !fs.existsSync(ready); attempt += 1) { await delay(20); }
        childPid = Number(fs.readFileSync(ready, "utf8"));
        assert.ok(Number.isInteger(childPid) && childPid > 1);
        launcher.stdout.destroy();
        fs.writeFileSync(pulse, "");
        const outcome = await Promise.race([ended, delay(3000, [null, null], { ref: false })]);
        groupStopped = outcome[1] === "SIGKILL";
        assert.deepEqual(outcome, [null, "SIGKILL"]);
    } finally {
        if (childPid && !groupStopped) { stopFixture(childPid); }
        if (launcher.exitCode === null && launcher.signalCode === null) { launcher.kill("SIGKILL"); }
        await ended;
    }
});
