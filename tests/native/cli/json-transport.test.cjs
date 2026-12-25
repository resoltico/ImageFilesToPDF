"use strict";

const assert = require("node:assert/strict");
const { Buffer } = require("node:buffer");
const { spawnSync } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const { readJson } = require("../../../src/cli/json-input.js");

const CLI = path.resolve(process.env.IFTP_TEST_CLI ?? path.resolve(__dirname, "../../../dist/Image-Files-to-PDF.cjs"));
const NODE = process.execPath;
const REQUEST_FROM_STDIN = [CLI, "machine", "plan", "--request", "-"];
const MAX_BYTES = 1024 * 1024;
const POSIX = process.platform !== "win32";
const CHILD_TIMEOUT = 10000;

function requestFile(context) {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), "iftp-json-"));
    context.after(() => fs.rmSync(directory, { recursive: true, force: true }));
    const file = path.join(directory, "request.json");
    fs.writeFileSync(file, "{}");
    return file;
}

function run(command, args, stdin = "ignore") {
    const result = spawnSync(command, args, { stdio: [stdin, "pipe", "pipe"], encoding: "utf8", timeout: CHILD_TIMEOUT });
    assert.ifError(result.error);
    assert.equal(result.signal, null, result.stderr);
    return result;
}

function refusal(result, { status, code, stage }) {
    assert.equal(result.status, status, result.stderr + result.stdout);
    assert.equal(result.stderr, "");
    const lines = result.stdout.split("\n");
    assert.equal(lines.length, 2, result.stdout);
    assert.equal(lines[1], "");
    const receipt = JSON.parse(lines[0]);
    assert.equal(receipt.operation, "plan");
    assert.equal(receipt.plan, null);
    assert.equal(receipt.issues.length, 1);
    const [issue] = receipt.issues;
    assert.deepEqual({ code: issue.code, stage: issue.stage, field: issue.field }, { code, stage, field: "request" });
    return issue;
}

test("unknown top-level commands produce human usage diagnostics", () => {
    const result = run(NODE, [CLI, "inspect"]);
    assert.equal(result.status, 2);
    assert.equal(result.stdout, "");
    assert.match(result.stderr, /Choose convert, plan, doctor or machine\./u);
});

test("a request file accepts exactly 1 MiB and refuses the next byte", (context) => {
    const file = requestFile(context);
    const data = Buffer.alloc(MAX_BYTES + 1, " ");
    data.write("[]");
    const args = [CLI, "machine", "plan", "--request", file];
    fs.writeFileSync(file, data.subarray(0, MAX_BYTES));
    refusal(run(NODE, args), { status: 2, code: "request-object", stage: "request" });
    fs.writeFileSync(file, data);
    refusal(run(NODE, args), { status: 2, code: "request-too-large", stage: "request" });
});

test("a machine request on terminal stdin is refused without waiting for input", { skip: !POSIX }, () => {
    const terminal = `
import os
import pty
import subprocess
import sys

master, slave = pty.openpty()
try:
    child = subprocess.run(sys.argv[1:], stdin=slave, timeout=5)
    sys.exit(child.returncode)
finally:
    os.close(slave)
    os.close(master)
`;
    refusal(run("python3", ["-c", terminal, NODE, ...REQUEST_FROM_STDIN]), { status: 2, code: "request-terminal", stage: "request" });
});

test("a write-only descriptor on stdin produces a structured read failure", { skip: !POSIX }, (context) => {
    const file = requestFile(context);
    const fd = fs.openSync(file, "w");
    try {
        const issue = refusal(run(NODE, REQUEST_FROM_STDIN, fd), { status: 2, code: "request-unreadable", stage: "request" });
        assert.equal(issue.message, "The JSON request could not be read from standard input.");
    } finally { fs.closeSync(fd); }
});

test("an already-canceled request refuses stdin before attaching a reader", () => {
    const script = `
        const assert = require("node:assert/strict");
        const { readJson } = require(process.argv[1]);
        const { stdin } = process;
        const pending = readJson(null, "request", AbortSignal.abort());
        assert.equal(stdin.listenerCount("data"), 0);
        assert.equal(stdin.destroyed, false);
        pending.then(
            () => assert.fail("A canceled request was accepted."),
            (error) => { assert.equal(error.name, "UserCanceled"); process.stdout.write("canceled"); }
        );
    `;
    const result = run(NODE, ["--eval", script, require.resolve("../../../src/cli/json-input.js")], "pipe");
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stdout, "canceled");
});

async function canceledFile(context, cancelAt) {
    const file = requestFile(context);
    const controller = new AbortController();
    const nativeOpen = fs.promises.open;
    let handle = null;
    let unread = null;
    context.mock.method(fs.promises, "open", async (...args) => {
        handle = await nativeOpen(...args);
        if (cancelAt === "opened") {
            unread = context.mock.method(handle, "read");
            controller.abort();
        }
        else if (cancelAt === "closed") { handle.once("close", () => controller.abort()); }
        else {
            const read = handle.read.bind(handle);
            context.mock.method(handle, "read", async (...params) => {
                // Close before the native read to cause EBADF when Stop and an I/O failure coincide.
                await handle.close();
                controller.abort();
                return read(...params);
            });
        }
        return handle;
    });
    await assert.rejects(readJson(file, "request", controller.signal), { name: "UserCanceled" });
    assert.equal(handle.fd, -1, "Stop releases the request file");
    if (unread) { assert.equal(unread.mock.callCount(), 0, "Stop must precede reading the file"); }
}

test("Stop just after opening a request file closes it without parsing", async (context) => {
    await canceledFile(context, "opened");
});

test("Stop during a failed request file read takes precedence over the transport error", async (context) => {
    await canceledFile(context, "read");
});

test("Stop as the file closes prevents processing otherwise valid JSON", async (context) => {
    await canceledFile(context, "closed");
});

test("a request file close error becomes an unreadable request without system error text", async (context) => {
    const file = requestFile(context);
    const { open } = fs.promises;
    context.mock.method(fs.promises, "open", async (...args) => {
        const opened = await open(...args);
        const close = opened.close.bind(opened);
        context.mock.method(opened, "close", async () => {
            await close();
            throw Object.assign(new Error("synthetic OS details"), { code: "EIO" });
        });
        return opened;
    });
    await assert.rejects(() => readJson(file, "request", new AbortController().signal), ({ issues: [problem] }) => {
        assert.equal(problem.stage, "request");
        assert.equal(problem.code, "request-unreadable");
        assert.equal(problem.message, `The JSON file could not be read: ${file}.`);
        return true;
    });
});

test("a programming fault in a file observation propagates as a fault", async (context) => {
    const file = requestFile(context);
    const fault = new TypeError("injected observation defect");
    context.mock.method(fs.promises, "stat", () => { throw fault; });
    await assert.rejects(() => readJson(file, "request", new AbortController().signal), (error) => error === fault);
});
