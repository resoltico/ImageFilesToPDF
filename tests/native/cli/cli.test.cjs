"use strict";

/*
 * The command line as people run it: a Node process with real streams, real
 * settings files and a real exit status.
 */

const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const { Buffer } = require("node:buffer");
const { once } = require("node:events");
const { spawn } = require("node:child_process");
const { parseReceipt } = require("../../integration/lib/receipt.cjs");

const CLI = path.resolve(__dirname, "../../../src/cli/entry.js");
const PRELOAD = path.resolve(__dirname, "../faults/preload.cjs");

function run(args, { fault, closeOutput = false, env = {} } = {}) {
    const child = spawn(process.execPath, [...(fault ? ["--require", PRELOAD] : []), CLI, ...args], {
        stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, ...env, ...(fault ? { IFTP_TEST_FAULT: fault } : {}) }
    });
    let stdout = "";
    let stderr = "";
    if (closeOutput) { child.stdout.destroy(); } else { child.stdout.on("data", (chunk) => { stdout += chunk; }); }
    child.stderr.on("data", (chunk) => { stderr += chunk; });
    return new Promise((resolve) => { child.on("close", (status) => resolve({ status, stdout, stderr })); });
}

function requestFile(context, content) {
    const folder = fs.mkdtempSync(path.join(os.tmpdir(), "iftp-cli-"));
    context.after(() => fs.rmSync(folder, { recursive: true, force: true }));
    const file = path.join(folder, "settings.json");
    if (content !== undefined) { fs.writeFileSync(file, content); }
    return { folder, file };
}

async function refusal(file, status, options) {
    const result = await run(["machine", "plan", "--request", file], options);
    assert.equal(result.status, status, result.stderr + result.stdout);
    return JSON.parse(result.stdout).issues[0];
}

test("help that cannot be written ends with a failure status", async () => {
    assert.equal((await run(["--help"], { closeOutput: true })).status, 1);
    assert.equal((await run(["--version"])).status, 0);
});

test("a synchronous receipt write failure keeps the report and ends with failure", async () => {
    const result = await run(["machine", "convert"], { fault: "stdout-write-throws" });
    assert.equal(result.status, 1);
    assert.equal(result.stdout, "");
    assert.match(result.stderr, /Standard output could not be completed\./u);
});

test("request validation refuses syntax, BOM, missing paths, and directories", async (context) => {
    for (const [content, code] of [["[1,", "request-json"], ["\uFEFF{}", "request-encoding"], ["[]", "request-object"]]) {
        const { file } = requestFile(context, content);
        assert.equal((await refusal(file, 2)).code, code);
    }
    const { file, folder } = requestFile(context);
    assert.equal((await refusal(file, 1)).code, "request-unreadable");
    assert.equal((await refusal(folder, 1)).code, "request-not-regular");
});

test("a request file that cannot be read is called unreadable", { skip: process.platform === "win32" || process.getuid?.() === 0 }, async (context) => {
    const { file } = requestFile(context, "{}");
    fs.chmodSync(file, 0o000);
    assert.equal((await refusal(file, 1)).code, "request-unreadable");
});

test("a request file replaced between its check and its opening is refused", async (context) => {
    const { file } = requestFile(context, "{}");
    assert.equal((await refusal(file, 1, { fault: "request-replaced" })).code, "request-not-regular");
});

test("machine CLI reports a fault before the command starts", async () => {
    const result = await run(["machine", "plan"], { fault: "signal-handlers" });
    assert.equal(result.status, 3);
    assert.equal(JSON.parse(result.stdout).state, "setup-failed");
});

test("an oversized open stdin produces a complete refusal and exits without waiting for EOF", { timeout: 8000 }, async (context) => {
    const { folder } = requestFile(context);
    const cwd = path.join(folder, "case");
    const state = path.join(folder, "state");
    fs.mkdirSync(cwd);
    const artifact = path.resolve(process.env.IFTP_TEST_CLI ?? path.resolve(__dirname, "../../../dist/Image-Files-to-PDF.cjs"));
    const child = spawn(process.execPath, [artifact, "machine", "convert", "--request", "-"], {
        cwd, stdio: ["pipe", "pipe", "pipe"], env: { ...process.env, HOME: folder, USERPROFILE: folder,
            LOCALAPPDATA: state, XDG_STATE_HOME: state }
    });
    context.after(() => { child.kill(); child.stdin.destroy(); });
    const closed = once(child, "close");
    const stdout = [];
    child.stdout.on("data", (chunk) => stdout.push(chunk));
    child.stderr.resume();
    child.stdin.on("error", () => undefined);
    child.stdin.write(Buffer.alloc(1048577, 32));
    const [status, signal] = await closed;
    assert.deepEqual([status, signal], [2, null]);
    assert.ok(!child.stdin.writableEnded, "the caller never sent EOF");
    const lines = Buffer.concat(stdout).toString("utf8").split("\n");
    assert.equal(lines.length, 2);
    assert.equal(lines[1], "");
    const result = JSON.parse(lines[0]);
    assert.equal(result.issues[0].code, "request-too-large");
    assert.deepEqual(result.documents, []);
    assert.deepEqual(fs.readdirSync(cwd), []);
    for (const candidate of [state, path.join(folder, "Library", "Application Support", "Image Files to PDF"),
        path.join(folder, "Downloads")]) {
        assert.ok(!fs.existsSync(candidate), `The refusal created ${path.relative(folder, candidate)}.`);
    }
});

test("advisory and conversion exact requests refuse a detectably unwritable parent before creating a candidate", {
    skip: process.platform === "win32" || process.getuid?.() === 0
}, async (context) => {
    const { folder, file } = requestFile(context);
    const output = path.join(folder, "denied");
    const state = path.join(folder, "state");
    const source = path.join(folder, "input.png");
    fs.mkdirSync(output, { mode: 0o555 });
    fs.writeFileSync(source, require("../../integration/lib/png-fixtures.cjs").pngFixtures().single);
    assert.throws(() => fs.writeFileSync(path.join(output, "negative-control"), ""), { code: "EACCES" });
    for (const mode of ["combined", "separate"]) {
        const destination = mode === "combined" ? { kind: "file", path: path.join(output, "target.pdf") } : { kind: "directory", path: output };
        fs.writeFileSync(file, JSON.stringify({ schemaVersion: 1, destination, inputs: [source], settings: { mode } }));
        for (const verb of ["plan", "convert"]) {
            const result = await run(["machine", verb, "--request", file], { env: { HOME: state, XDG_STATE_HOME: state } });
            assert.equal(result.status, 1, result.stdout);
            const receipt = JSON.parse(result.stdout);
            const [issue] = receipt.issues;
            assert.equal(issue.code, "destination-denied");
            assert.equal(issue.stage, "planning");
            assert.equal(path.resolve(issue.params.path), path.resolve(output));
            if (verb === "convert") { assert.deepEqual(receipt.documents, []); }
            assert.deepEqual(fs.readdirSync(output), []);
            if (fs.existsSync(state)) {
                assert.ok(!fs.readdirSync(state, { recursive: true }).some((entry) => path.basename(entry).startsWith("run-")));
            }
        }
    }
});


test("a one-time reporting failure retains plan and selection evidence in a versioned receipt", async (context) => {
    const { folder, file } = requestFile(context);
    const input = path.join(folder, "input");
    fs.mkdirSync(input);
    const visible = path.join(input, "visible.png");
    fs.writeFileSync(visible, require("../../integration/lib/png-fixtures.cjs").pngFixtures().single);
    fs.writeFileSync(path.join(input, ".hidden.png"), "This must never be opened.");
    const output = path.join(folder, "advisory.pdf");
    fs.writeFileSync(file, JSON.stringify({ schemaVersion: 1, inputs: [input, visible], destination: { kind: "file", path: output } }));
    const result = await run(["machine", "plan", "--request", file], { fault: "receipt-serialization-fails" });
    assert.equal(result.status, 1, result.stdout + result.stderr);
    assert.equal(result.stderr, "");
    const receipt = parseReceipt(result.stdout);
    assert.equal(receipt.schemaVersion, 3);
    assert.equal(receipt.toolVersion, "6.0.0");
    assert.equal(receipt.state, "incomplete");
    assert.equal(path.basename(receipt.plan.documents[0].sources[0]), "visible.png");
    assert.deepEqual(receipt.skipped.map(({ path: skipped, code }) => [path.basename(skipped), code]), [[".hidden.png", "hidden"]]);
    assert.deepEqual(receipt.duplicates.map(({ path: duplicate }) => path.basename(duplicate)), ["visible.png"]);
    assert.ok(receipt.issues.some((issue) => issue.stage === "reporting" && /receipt serialization failed/u.test(issue.message)));
    assert.ok(!fs.existsSync(output));
});

test("persistent serialization failure writes one plain diagnostic and no partial receipt", async () => {
    const result = await run(["machine", "plan"], { fault: "receipt-serialization-fails", env: { IFTP_TEST_PERSIST_FAILURE: "1" } });
    assert.equal(result.status, 1);
    assert.equal(result.stdout, "");
    assert.equal(result.stderr, "The command failed unexpectedly. Injected: receipt serialization failed\n");
});

test("an unexpected command teardown failure is carried in the machine receipt", async () => {
    const result = await run(["machine", "plan"], { fault: "command-close-fails" });
    assert.equal(result.status, 1);
    assert.equal(result.stderr, "");
    const receipt = parseReceipt(result.stdout);
    assert.equal(receipt.state, "invalid-request");
    assert.ok(receipt.issues.some((issue) => /command teardown failed/u.test(issue.message)));
});
