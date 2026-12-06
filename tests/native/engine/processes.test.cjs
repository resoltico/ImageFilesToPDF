"use strict";

/*
 * Native commands as the engine runs them: real child processes, with their
 * output limit, their failures and a deadline. A controlled clock and child
 * stand-ins exercise failures that the operating system cannot provide on cue.
 */

const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const childProcess = require("node:child_process");
const { EventEmitter, once } = require("node:events");
const { PassThrough } = require("node:stream");
const { Buffer } = require("node:buffer");
const { setTimeout: delay } = require("node:timers/promises");
const { performance } = require("node:perf_hooks");
const test = require("node:test");
const { commandSession, commandOutput } = require("../../../src/engine/processes.js");
const { message } = require("../../../src/core/messages.js");
const { IssueError, OperationError } = require("../../../src/core/errors.js");
const { inspectModule } = require("../../unit/ports/inspect-module.cjs");

const node = (script) => [process.execPath, "-e", script];
const DRAIN_MS = 1000;
const WITNESS_MS = 10000;
const POLL_MS = 20;
const FIXTURE_WATCHDOG_MS = 35000;
const LATE_OUTPUT = "descendant wrote after direct exit\n";

test("a command that cannot start reports the system's reason", async () => {
    const commands = commandSession();
    try {
        const result = await commands.request([path.join(path.dirname(process.execPath), "no-such-command")]);
        assert.match(result.error, /ENOENT/u);
        assert.equal(result.settlement, "settled");
        const missingParent = await commands.request([path.join(path.dirname(process.execPath), "no-such-parent", "no-such-command")]);
        assert.match(missingParent.error, /ENOENT/u);
        assert.equal(missingParent.settlement, "settled");
    } finally { commands.close(); }
});

test("a native command receives explicit environment values in its spawned child", async () => {
    const commands = commandSession();
    try {
        const argv = node("process.stdout.write(process.env.IFTP_NATIVE_WITNESS)");
        const result = await commands.request(argv, { env: { IFTP_NATIVE_WITNESS: "child witness" } });
        assert.equal(commandOutput(result, argv, "testing"), "child witness");
        assert.equal(result.settlement, "settled");
    } finally { commands.close(); }
});

// The module reads the clock when it loads, so it is loaded again under the stand-in.
function freshProcesses() {
    const file = require.resolve("../../../src/engine/processes.js");
    delete require.cache[file];
    delete require.cache[require.resolve("../../../src/engine/command-host.js")];
    return require("../../../src/engine/processes.js");
}

async function waitFor(check, description, budget = WITNESS_MS) {
    const deadline = performance.now() + budget;
    for (;;) {
        const value = check();
        if (value) { return value; }
        if (performance.now() > deadline) { assert.fail(`The native fixture did not report ${description}.`); }
        await delay(POLL_MS);
    }
}

test("a command that runs past its deadline is stopped", { timeout: 45000 }, async (context) => {
    using scratch = fs.mkdtempDisposableSync(path.join(os.tmpdir(), "iftp-command-deadline-"));
    const started = path.join(scratch.path, "started");
    context.mock.timers.enable({ apis: ["setTimeout"] });
    const commands = freshProcesses().commandSession();
    try {
        const argv = [...node("require('node:fs').writeFileSync(process.argv[1], 'started'); setInterval(() => {}, 1000);"), started];
        const pending = commands.request(argv, { timeoutMs: 2000 });
        await waitFor(() => fs.existsSync(started), "command execution", FIXTURE_WATCHDOG_MS);
        context.mock.timers.tick(2000);
        const result = await pending;
        assert.equal(result.error, "The native command timed out.");
        assert.equal(result.cause, "timeout");
        assert.throws(() => commandOutput(result, argv, "checking"), (failure) => failure.issues[0].code === "native-timeout");
    } finally { await commands.close(); }
});

test("an argument list past the system's budget is refused before anything runs", () => {
    const commands = commandSession();
    try {
        assert.throws(() => commands.request([process.execPath, "x".repeat(200000)]),
            (error) => error.message === message("commandArgumentBudgetExceeded"));
    } finally { commands.close(); }
});

test("the session handles Ctrl+C and POSIX termination, and removes only its own listeners", () => {
    const posix = process.platform !== "win32";
    const listeners = () => [process.listeners("SIGINT"), process.listeners("SIGTERM")];
    for (const signal of posix ? ["SIGINT", "SIGTERM"] : ["SIGINT"]) {
        const before = listeners();
        const commands = commandSession();
        try {
            assert.deepEqual(listeners(), [[...before[0], commands.requestStop],
                posix ? [...before[1], commands.requestStop] : before[1]]);
            process.emit(signal);
            assert.equal(commands.stopped(), true);
            assert.throws(() => commands.checkpoint(), { name: "UserCanceled" });
            assert.throws(() => commands.request(node("")), { name: "UserCanceled" });
        } finally { commands.close(); }
        assert.deepEqual(listeners(), before);
    }
});

test("a failed command is described by what it said, or else by how it ended", async () => {
    const commands = commandSession();
    try {
        const argv = node("process.exit(3)");
        for (const [script, detail] of [
            ["process.stderr.write(' spoke '); process.exit(1)", "spoke"],
            ["process.stdout.write('only out'); process.exit(1)", "only out"],
            ["process.exit(3)", "3"],
            ["process.kill(process.pid, 'SIGKILL')", process.platform === "win32" ? "1" : "SIGKILL"]
        ]) {
            const result = await commands.request(node(script));
            assert.throws(() => commandOutput(result, argv, "testing"), (error) => error.diagnostic.message === detail, script);
        }
        assert.equal(commandOutput(await commands.request(node("process.stdout.write('ok')")), argv, "testing"), "ok");
    } finally { commands.close(); }
});


function exited(pid) {
    try {
        process.kill(pid, 0);
        if (process.platform !== "linux") { return false; }
        const stat = fs.readFileSync(`/proc/${pid}/stat`, "utf8");
        return stat[stat.lastIndexOf(")") + 2] === "Z";
    }
    catch (error) {
        if (error.code === "ESRCH" || error.code === "ENOENT") { return true; }
        throw error;
    }
}

test("the output limit refuses the command and reaps its writer", async () => {
    const commands = commandSession();
    const argv = node("process.stdout.write(process.pid + '\\n'); const b = Buffer.alloc(1 << 20, 97); for (let i = 0; i < 10; i += 1) { process.stdout.write(b); } setInterval(() => {}, 1000);");
    try {
        const result = await commands.request(argv);
        assert.equal(result.error, "The native command exceeded its output limit.");
        assert.equal(result.settlement, "uncertain");
        assert.throws(() => commandOutput(result, argv, "checking"), (failure) => failure.diagnostic.message === result.error);
        const pid = Number(result.stdout.split("\n", 1)[0]);
        assert.ok(Number.isInteger(pid) && pid > 1);
        await waitFor(() => exited(pid), "the output writer exiting");
    } finally { await commands.close(); }
});

const HOLD_OUTPUT = `
    const fs = require("node:fs");
    const path = require("node:path");
    const file = (name) => path.join(process.argv[1], name);
    function witness(name, value) {
        fs.writeFileSync(file(name + ".new"), JSON.stringify(value));
        fs.renameSync(file(name + ".new"), file(name));
    }
    let written = false;
    witness("ready", process.pid);
    setInterval(() => {
        if (written || !fs.existsSync(file("write"))) { return; }
        written = true;
        try { witness("attempted", { bytes: fs.writeSync(1, ${JSON.stringify(LATE_OUTPUT)}) }); }
        catch (error) { witness("attempted", { error: error.code }); }
    }, 5);
    setTimeout(() => process.exit(1), ${FIXTURE_WATCHDOG_MS});
`;

const START_HOLDER = `
    const { spawn } = require("node:child_process");
    const fs = require("node:fs");
    const path = require("node:path");
    const child = spawn(process.execPath, ["-e", process.argv[1], process.argv[2]], { stdio: ["ignore", 1, "ignore"] });
    const leader = path.join(process.argv[2], "leader");
    fs.writeFileSync(leader + ".new", String(process.pid));
    fs.renameSync(leader + ".new", leader);
    child.on("error", (error) => { throw error; });
    setInterval(() => {
        if (fs.existsSync(path.join(process.argv[2], "exit"))) { process.exit(0); }
    }, 5);
    setTimeout(() => process.exit(1), ${FIXTURE_WATCHDOG_MS});
`;

function readWitness(folder, name) {
    const file = path.join(folder, name);
    return waitFor(() => fs.existsSync(file) && JSON.parse(fs.readFileSync(file, "utf8")), name);
}

function observeChild(context) {
    const { spawn } = childProcess;
    const observation = { child: null, closed: false, output: "" };
    context.mock.method(childProcess, "spawn", (file, args, options) => {
        // Both children run fixture scripts. Keep coverage in the adapter under
        // test and let the fixtures start without the source-runner preload.
        const env = { ...(options.env ?? process.env) };
        delete env.NODE_OPTIONS;
        delete env.NODE_V8_COVERAGE;
        const child = spawn(file, args, { ...options, env });
        observation.child = child;
        child.once("close", () => { observation.closed = true; });
        child.stdout.on("data", (bytes) => { observation.output += bytes.toString("utf8"); });
        return child;
    });
    return observation;
}

async function inheritedPipeEvidence(folder, observation) {
    const terminal = once(observation.child, "message");
    const descendant = await readWitness(folder, "ready");
    try {
        fs.writeFileSync(path.join(folder, "exit"), "");
        const [{ outcome }] = await terminal;
        assert.deepEqual(outcome, { status: 0, signal: null });
        const aliveAfterDirectExit = !exited(descendant);
        if (aliveAfterDirectExit && !observation.closed) {
            fs.writeFileSync(path.join(folder, "write"), "");
        }
        const retained = await waitFor(() => {
            if (observation.output.includes(LATE_OUTPUT)) { return "retained"; }
            return observation.closed && "closed";
        }, "a descendant write or pipe closure");
        const descendantAlive = !exited(descendant);
        // A retained pipe must carry the witnessed write. After actual pipe
        // closure, the descendant's attempted write need not finish.
        const attempt = retained === "retained" ? await readWitness(folder, "attempted") : null;
        return { attempt, retained, descendant, aliveAfterDirectExit, descendantAlive };
    } catch (error) {
        if (!exited(descendant)) { process.kill(descendant, "SIGKILL"); }
        throw error;
    }
}

async function checkDrain(context, response, observed, { attempt, retained, aliveAfterDirectExit, descendantAlive }) {
    context.diagnostic(JSON.stringify({ platform: process.platform, state: retained, directExitCode: observed.child.exitCode,
        aliveAfterDirectExit, descendantAlive, descendantWrite: attempt,
        stdoutEnded: observed.child.stdout.readableEnded, stderrEnded: observed.child.stderr.readableEnded }));
    if (retained === "retained") {
        assert.ok(descendantAlive, "The writer must still be alive when testing its retained pipe.");
        assert.deepEqual(attempt, { bytes: LATE_OUTPUT.length });
        assert.equal(observed.closed, false);
        context.mock.timers.tick(DRAIN_MS);
        const result = await response;
        assert.equal(result.error, "The native command did not drain its output.");
        assert.equal(result.settlement, "uncertain");
        assert.equal(result.stdout, LATE_OUTPUT);
    } else {
        assert.equal(process.platform, "win32", "POSIX must retain the inherited stdout pipe.");
        assert.ok(observed.child.stdout.readableEnded && observed.child.stderr.readableEnded);
        const result = await response;
        assert.equal(result.error, "");
        assert.equal(result.settlement, "settled");
        assert.equal(result.stdout, "");
    }
}

test("the native drain follows observed inherited-pipe lifetime after the direct child exits", { timeout: 30000 }, async (context) => {
    using scratch = fs.mkdtempDisposableSync(path.join(os.tmpdir(), "iftp-inherited-pipes-"));
    context.mock.timers.enable({ apis: ["setTimeout"] });
    const observed = observeChild(context);
    const commands = freshProcesses().commandSession();
    let evidence = null;
    try {
        const response = commands.request([...node(START_HOLDER), HOLD_OUTPUT, scratch.path]);
        evidence = await inheritedPipeEvidence(scratch.path, observed);
        await checkDrain(context, response, observed, evidence);
    } finally {
        if (evidence && !exited(evidence.descendant)) { process.kill(evidence.descendant, "SIGKILL"); }
        if (observed.child?.exitCode === null && observed.child.signalCode === null) { observed.child.kill("SIGKILL"); }
        commands.close();
    }
});

test("the drain deadline retains collected output and refuses uncertain writes on any platform", async (context) => {
    context.mock.timers.enable({ apis: ["setTimeout"] });
    const child = Object.assign(new EventEmitter(), { exitCode: 0, signalCode: null, stdout: new PassThrough(), stderr: new PassThrough() });
    child.unref = context.mock.fn();
    child.kill = context.mock.fn();
    context.mock.method(childProcess, "spawn", () => child);
    const commands = freshProcesses().commandSession();
    try {
        const argv = node("");
        const response = commands.request(argv);
        child.stdout.write("prior evidence");
        child.emit("exit", 0, null);
        context.mock.timers.tick(DRAIN_MS - 1);
        assert.equal(child.stdout.destroyed, false);
        assert.equal(child.stderr.destroyed, false);
        context.mock.timers.tick(1);
        const result = await response;
        assert.deepEqual(result, { status: 0, signal: null, error: "The native command did not drain its output.",
            settlement: "uncertain", stdout: "prior evidence", stderr: "" });
        assert.ok(child.stdout.destroyed && child.stderr.destroyed);
        assert.equal(child.unref.mock.callCount(), 1);
        assert.throws(() => commandOutput(result, argv, "writing"), (error) => error instanceof IssueError &&
            !(error instanceof OperationError) && error.diagnostic.settlement === "uncertain");
        assert.throws(() => commandOutput(result, argv, "reading", true), (error) => error instanceof OperationError &&
            error.diagnostic.settlement === "uncertain");
    } finally { commands.close(); }
});

test("a killed command with no close acknowledgement retains its original failure", async (context) => {
    context.mock.timers.enable({ apis: ["setTimeout"] });
    const child = Object.assign(new EventEmitter(), {
        exitCode: null, signalCode: null, stdout: new PassThrough(), stderr: new PassThrough(),
        kill: context.mock.fn(() => true), unref: context.mock.fn()
    });
    const { settleChild } = inspectModule(require.resolve("../../../src/engine/processes.js"), ["settleChild"]);
    const response = Promise.withResolvers();
    settleChild(child, { stop: new AbortController().signal, timeoutMs: 2000, windows: null }, response.resolve);
    child.stderr.write("prior evidence");
    context.mock.timers.tick(2000);
    assert.deepEqual(child.kill.mock.calls.map(({ arguments: args }) => args), [["SIGKILL"]]);
    assert.equal(child.stdout.destroyed, false);
    context.mock.timers.tick(DRAIN_MS - 1);
    assert.equal(child.stderr.destroyed, false);
    context.mock.timers.tick(1);
    const result = await response.promise;
    assert.deepEqual(result, {
        status: null, signal: null, error: "The native command timed out.", cause: "timeout",
        settlement: "uncertain", stdout: "", stderr: "prior evidence"
    });
    assert.ok(child.stdout.destroyed && child.stderr.destroyed);
    assert.equal(child.unref.mock.callCount(), 1);
});

test("late output overflow preserves the first error and the existing drain deadline", async (context) => {
    context.mock.timers.enable({ apis: ["setTimeout"] });
    const child = Object.assign(new EventEmitter(), {
        exitCode: 1, signalCode: null, stdout: new PassThrough(), stderr: new PassThrough(),
        kill: context.mock.fn(() => false), unref: context.mock.fn()
    });
    context.mock.method(childProcess, "spawn", () => child);
    const commands = freshProcesses().commandSession();
    try {
        const response = commands.request(node(""));
        child.emit("error", new Error("first failure"));
        child.emit("exit", 1, null);
        context.mock.timers.tick(DRAIN_MS - 1);
        child.stdout.write(Buffer.alloc(9 * 1024 * 1024));
        child.emit("error", new Error("later failure"));
        assert.deepEqual(child.kill.mock.calls.map(({ arguments: args }) => args), [["SIGKILL"]]);
        assert.equal(child.stdout.destroyed, false);
        context.mock.timers.tick(1);
        assert.deepEqual(await response, { status: 1, signal: null, error: "first failure",
            settlement: "uncertain", stdout: "", stderr: "" });
        assert.equal(child.stdout.destroyed, true);
    } finally { commands.close(); }
});

test("Stop kills the running command and its native child", { timeout: 15000 }, async () => {
    using scratch = fs.mkdtempDisposableSync(path.join(os.tmpdir(), "iftp-native-stop-"));
    const commands = commandSession();
    const argv = [...node(START_HOLDER), HOLD_OUTPUT, scratch.path];
    const pending = commands.request(argv);
    const descendant = await readWitness(scratch.path, "ready");
    const leader = await readWitness(scratch.path, "leader");
    try {
        commands.requestStop();
        const result = await pending;
        assert.throws(() => commandOutput(result, argv, "checking"), { name: "UserCanceled" });
        await waitFor(() => exited(leader) && exited(descendant), "both native processes exiting");
    } finally {
        for (const pid of [leader, descendant]) { if (!exited(pid)) { process.kill(pid, "SIGKILL"); } }
        await commands.close();
    }
});

test("an abrupt engine exit leaves no running command or native child", { timeout: 15000 }, async () => {
    using scratch = fs.mkdtempDisposableSync(path.join(os.tmpdir(), "iftp-native-crash-"));
    const engine = childProcess.spawn(process.execPath, ["-e", `
        const { commandSession } = require(process.argv[1]);
        const commands = commandSession();
        void commands.request([process.execPath, "-e", ...process.argv.slice(2)]);
    `, require.resolve("../../../src/engine/processes.js"), START_HOLDER, HOLD_OUTPUT, scratch.path], { stdio: "ignore" });
    const terminal = once(engine, "close");
    try {
        const descendant = await readWitness(scratch.path, "ready");
        const leader = await readWitness(scratch.path, "leader");
        try {
            engine.kill("SIGKILL");
            await terminal;
            await waitFor(() => exited(leader) && exited(descendant), "both native processes exiting after the engine");
        } finally {
            for (const pid of [leader, descendant]) { if (!exited(pid)) { process.kill(pid, "SIGKILL"); } }
        }
    } finally {
        if (engine.exitCode === null && engine.signalCode === null) { engine.kill("SIGKILL"); }
        await terminal;
    }
});
