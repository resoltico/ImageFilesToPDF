"use strict";

/*
 * A platform helper is a long-lived child answering one JSON line per request.
 * These helpers are small Node programs; the session around them is real.
 */

const assert = require("node:assert/strict");
const { Buffer } = require("node:buffer");
const childProcess = require("node:child_process");
const { EventEmitter, once } = require("node:events");
const path = require("node:path");
const test = require("node:test");
const { setImmediate } = require("node:timers");
const { helperSession } = require("../../../src/engine/line-helper.js");
const { NATIVE_FRAME_BYTES } = require("../../../src/engine/platform/helper-codec.js");
const modulePath = require.resolve("../../../src/engine/line-helper.js");

const helper = (script) => helperSession(process.execPath, ["-e", script], { detached: false });
const ECHO = "require('node:readline').createInterface({ input: process.stdin }).on('line', (line) => process.stdout.write(line + '\\n'));";

function freshHelper(context) {
    // Load through the normal source hook after installing a transport or clock seam.
    const previous = require.cache[modulePath];
    delete require.cache[modulePath];
    context.after(() => { require.cache[modulePath] = previous; });
    return require("../../../src/engine/line-helper.js").helperSession;
}

test("requests are answered in turn, and the session closes cleanly", async () => {
    const session = helper(ECHO);
    const [first, second] = await Promise.all([session.request({ index: 1 }), session.request({ index: 2 })]);
    assert.deepEqual([first, second], [{ index: 1 }, { index: 2 }]);
    await session.close();
});

test("a helper queue refuses excess requests and accepts no requests during shutdown", async () => {
    const session = helper(ECHO);
    try {
        const indices = Array.from({ length: 32 }, (unused, index) => index);
        const pending = Promise.all(indices.map((index) => session.request(index)));
        await assert.rejects(session.request(32), /cannot accept another request/u);
        assert.deepEqual(await pending, indices);
    } finally {
        const closing = session.close();
        await assert.rejects(session.request(null), /cannot accept another request/u);
        await closing;
    }
});

test("individually valid requests cannot exceed the combined helper queue byte budget", async () => {
    const session = helper("require('node:readline').createInterface({ input: process.stdin }).on('line', () => process.stdout.write('true\\n'));");
    try {
        const pending = session.request("a".repeat(NATIVE_FRAME_BYTES - 2));
        await assert.rejects(session.request(null), /cannot accept another request/u);
        assert.equal(await pending, true);
        assert.equal(await session.request(null), true);
    } finally { await session.close(); }
});

test("a helper that ends without answering is reported by what it said, or by its silence", async () => {
    const spoke = helper("process.stderr.write('helper broke'); process.exit(1);");
    await assert.rejects(spoke.request({}), /^Error: helper broke$/u);
    await spoke.close();
    const silent = helper("process.exit(0);");
    await assert.rejects(silent.request({}), /ended before answering/u);
    await silent.close();
});

test("a helper that closes stdin preserves stderr and settles queued requests", { timeout: 5000 }, async () => {
    const session = helper(`
        process.stdin.once('data', () => {
            process.stdin.once('close', () => {
                process.stdout.write('"input closed"\\n');
                setTimeout(() => process.stderr.write('The helper closed its input.\\n'), 100);
            });
            process.stdin.destroy();
        });
    `);
    assert.equal(await session.request({ begin: true }), "input closed");
    const results = await Promise.allSettled([session.request({ large: "x".repeat(1048576) }), session.request({ later: true })]);
    assert.deepEqual(results.map(({ status }) => status), ["rejected", "rejected"]);
    assert.equal(results[0].reason, results[1].reason);
    assert.equal(results[0].reason.message, "The helper closed its input.");
    await session.close();
});

function closedInputChild(code, synchronous = false) {
    const writes = [];
    const input = new EventEmitter();
    input.write = (frame) => {
        writes.push(frame);
        const error = Object.assign(new Error(`write ${code}`), { code });
        if (synchronous) { throw error; }
        input.emit("error", error);
    };
    input.end = () => undefined;
    const child = Object.assign(new EventEmitter(), {
        stdin: input, stdout: new EventEmitter(), stderr: new EventEmitter(), exitCode: null, signalCode: null,
        kill(signal) { this.signalCode = signal; this.emit("exit", null, signal); this.emit("close", null, signal); }
    });
    return { child, writes };
}

for (const [code, synchronous] of [["EPIPE", false], ["EOF", false], ["EOF", true]]) {
    test(`input ${code} (${synchronous ? "throw" : "event"}) drains diagnostics before bounding the wait for a live peer`,
        { timeout: 2000 }, async (context) => {
            context.mock.timers.enable({ apis: ["setTimeout"] });
            const { child, writes } = closedInputChild(code, synchronous);
            context.mock.method(childProcess, "spawn", () => child);
            context.after(() => { if (child.signalCode === null) { child.kill("SIGKILL"); } });
            const start = freshHelper(context);
            const session = start(process.execPath, [], { detached: false });
            const pending = Promise.allSettled([session.request({ active: true }), session.request({ queued: true })]);
            await Promise.resolve();
            assert.equal(child.signalCode, null, "A write-side close must allow stderr to drain.");
            child.stderr.emit("data", Buffer.from("The helper closed its input."));
            context.mock.timers.tick(1000);
            assert.equal(child.signalCode, "SIGKILL");
            const [active, queued] = await pending;
            assert.equal(active.reason, queued.reason);
            assert.equal(active.reason.message, "The helper closed its input.");
            assert.deepEqual(writes, ['{"active":true}\n']);
            await session.close();
        });
}

test("a substantive write error keeps its native diagnosis for active and queued requests", async (context) => {
    const { child, writes } = closedInputChild("EIO");
    context.mock.method(childProcess, "spawn", () => child);
    const start = freshHelper(context);
    const session = start(process.execPath, [], { detached: false });
    const [active, queued] = await Promise.allSettled([session.request({ active: true }), session.request({ queued: true })]);
    assert.equal(active.reason.code, "EIO");
    assert.equal(active.reason.message, "write EIO");
    assert.equal(active.reason, queued.reason);
    assert.deepEqual(writes, ['{"active":true}\n']);
    await session.close();
});

test("a last in-flight reply may settle its request but an unsolicited reply cannot settle the unsent queue", async (context) => {
    const { child, writes } = closedInputChild("EPIPE");
    context.mock.method(childProcess, "spawn", () => child);
    const start = freshHelper(context);
    const session = start(process.execPath, [], { detached: false });
    const first = session.request({ active: true });
    const next = session.request({ queued: true });
    const refused = assert.rejects(next, /unsolicited response/u);
    await Promise.resolve();
    child.stdout.emit("data", Buffer.from('"last valid reply"\n'));
    assert.equal(await first, "last valid reply");
    await new Promise((resolve) => { setImmediate(resolve); });
    child.stdout.emit("data", Buffer.from('"unsolicited"\n'));
    await refused;
    assert.deepEqual(writes, ['{"active":true}\n']);
    await session.close();
});

test("a reply that is not JSON fails the request, ends the helper, and later requests fail too", async () => {
    const session = helper("process.stdin.once('data', () => process.stdout.write('not json\\n')); setInterval(() => {}, 1000);");
    await assert.rejects(session.request({}), /not valid JSON/u);
    await assert.rejects(session.request({}), /not valid JSON/u);
    await session.close();
});

test("a helper that writes more than the limit to standard error is stopped", async () => {
    const session = helper("const b = 'e'.repeat(1 << 20); for (let i = 0; i < 9; i += 1) { process.stderr.write(b); } setInterval(() => {}, 1000);");
    await assert.rejects(session.request({}));
    await session.close();
});

test("a helper that cannot start fails its request", async () => {
    const session = helperSession(path.join(path.dirname(process.execPath), "no-such-helper"), [], { detached: false });
    await assert.rejects(session.request({}));
    await assert.rejects(session.close());
});

test("a request past its deadline stops the helper", async (context) => {
    context.mock.timers.enable({ apis: ["setTimeout"] });
    // The module reads the clock when it loads, so it is loaded again under the stand-in.
    const start = freshHelper(context);
    const session = start(process.execPath, ["-e", "setInterval(() => {}, 1000);"], { detached: false });
    const pending = session.request({});
    await new Promise((resolve) => { setImmediate(resolve); });
    context.mock.timers.tick(900000);
    await assert.rejects(pending);
    await session.close();
});


test("a short request deadline stops an unresponsive helper and rejects queued requests", async (context) => {
    context.mock.timers.enable({ apis: ["setTimeout"] });
    const start = freshHelper(context);
    const session = start(process.execPath, ["-e", "setInterval(() => {}, 1000);"], { detached: false });
    const requests = Promise.allSettled([session.request({ protect: true }, { timeoutMs: 60000 }), session.request({ release: true })]);
    await Promise.resolve();
    try {
        context.mock.timers.tick(60000);
        const guard = new Error("custom deadline did not settle the requests");
        let watchdog;
        const stalled = new Promise((unused, reject) => {
            watchdog = setImmediate(() => reject(guard));
        });
        try {
            const results = await Promise.race([requests, stalled]);
            assert.deepEqual(results.map(({ status }) => status), ["rejected", "rejected"]);
            assert.match(results[0].reason.message, /before its deadline/u);
            assert.equal(results[1].reason, results[0].reason);
        } finally { clearImmediate(watchdog); }
    } finally {
        context.mock.timers.tick(900000);
        await requests;
        await session.close();
    }
});

test("split UTF-8 reply bytes are decoded after the entire frame arrives", async () => {
    const session = helper("process.stdin.once('data', () => { const bytes = Buffer.from('\"é\"\\n'); process.stdout.write(bytes.subarray(0, 2)); setImmediate(() => process.stdout.write(bytes.subarray(2))); }); process.stdin.resume();");
    assert.equal(await session.request({}), "é");
    await session.close();
});

test("an oversized unterminated response poisons active and queued requests", async () => {
    const session = helper("process.stdin.once('data', () => { const chunk = Buffer.alloc(1 << 20, 97); for (let n = 0; n < 9; n += 1) process.stdout.write(chunk); }); process.stdin.resume();");
    const results = await Promise.allSettled([session.request({ index: 1 }), session.request({ index: 2 })]);
    assert.deepEqual(results.map(({ status }) => status), ["rejected", "rejected"]);
    assert.equal(results[0].reason, results[1].reason);
    assert.match(results[0].reason.message, /response exceeded its byte limit/u);
    await session.close();
});

test("EOF in the middle of a JSON frame refuses it", async () => {
    const session = helper("process.stdin.once('data', () => { process.stdout.write('{\"valid\":true}', () => process.exit(0)); });");
    await assert.rejects(session.request({}), /ended before answering/u);
    await session.close();
});

test("an oversized encoded request is refused while the same native helper can answer later requests", async () => {
    const session = helper(ECHO);
    const budget = NATIVE_FRAME_BYTES - Buffer.byteLength(JSON.stringify({ value: "" }));
    try {
        await assert.rejects(session.request({ value: "a".repeat(budget + 1) }), /request exceeded its byte limit/u);
        assert.deepEqual(await session.request({ next: true }), { next: true });
    } finally { await session.close(); }
});

test("shutdown terminates a native helper that stays alive after its input ends", { timeout: 8000 }, async (context) => {
    const { spawn } = childProcess;
    let child = null;
    context.mock.method(childProcess, "spawn", (...args) => { child = spawn(...args); return child; });
    const start = freshHelper(context);
    const listeners = process.listenerCount("exit");
    const session = start(process.execPath, ["-e", String.raw`
        process.stdin.once("data", () => process.stdout.write("true\n"));
        process.stdin.resume();
        setInterval(() => {}, 1000);
    `], { detached: false });
    context.after(() => {
        if (child.exitCode === null && child.signalCode === null) { child.kill("SIGKILL"); }
    });
    const reaped = once(child, "close");
    assert.equal(await session.request({ ready: true }), true);
    await assert.rejects(session.close(), /did not settle after shutdown/u);
    const [, signal] = await reaped;
    assert.equal(signal, "SIGKILL");
    assert.ok(child.stdin.destroyed && child.stdout.destroyed && child.stderr.destroyed);
    assert.equal(process.listenerCount("exit"), listeners);
});
