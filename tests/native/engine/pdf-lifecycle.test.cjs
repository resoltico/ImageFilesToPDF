"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const { spawn, execFileSync } = require("node:child_process");
const { once } = require("node:events");
const { setTimeout: delay } = require("node:timers/promises");

const cli = path.resolve(process.env.IFTP_TEST_CLI ?? "dist/Image-Files-to-PDF.cjs");
const preload = path.resolve(__dirname, "../faults/pdf-sink.cjs");

async function untilExists(file, milliseconds = 25000) {
    const deadline = Date.now() + milliseconds;
    while (!fs.existsSync(file)) {
        assert.ok(Date.now() < deadline, `Timed out waiting for ${file}`);
        await delay(10);
    }
}

function workspaceRoot(home, state) {
    return process.platform === "darwin" ? path.join(home, "Library/Application Support/Image Files to PDF/Workspaces")
        : path.join(state, "image-files-to-pdf/workspaces");
}

function childRun(context, mode) {
    const folder = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "iftp-pdf-sink-")));
    context.after(() => fs.rmSync(folder, { recursive: true, force: true }));
    const home = path.join(folder, "home");
    const state = path.join(folder, "state");
    fs.mkdirSync(home);
    const ready = path.join(folder, "ready");
    const release = path.join(folder, "release");
    const output = path.join(folder, "out.pdf");
    const source = path.join(folder, "image.png");
    execFileSync("vips", ["black", source, "256", "192", "--bands=3"]);
    const request = path.join(folder, "request.json");
    fs.writeFileSync(request, JSON.stringify({
        schemaVersion: 2, contract: "image-files-to-pdf/request/destination", inputs: [source], destination: { kind: "file", path: output }
    }));
    const env = { ...process.env, HOME: home, XDG_STATE_HOME: state, IFTP_SINK_READY: ready,
        ...(mode === "slow" || mode === "interrupt" || mode === "crash" ? { IFTP_SINK_RELEASE: release } : { IFTP_SINK_FAULT: mode }) };
    const convert = ["machine", "convert", "--request", request];
    const child = spawn(process.execPath, ["--require", preload, cli, ...convert], { env, stdio: ["ignore", "pipe", "pipe"] });
    context.after(() => { if (child.exitCode === null && child.signalCode === null) { child.kill("SIGKILL"); } });
    let stderr = "", stdout = "";
    child.stdout.setEncoding("utf8").on("data", (chunk) => { stdout += chunk; });
    child.stderr.setEncoding("utf8").on("data", (chunk) => { stderr += chunk; });
    const settled = once(child, "close").then(([status, signal]) => ({ status, signal, stdout, stderr }));
    return { child, settled, root: workspaceRoot(home, state), ready, release, output, env, convert };
}

async function inspectStalledWriter(run, mode) {
    const [workspace] = fs.readdirSync(run.root);
    assert.ok(fs.existsSync(path.join(run.root, workspace, "pdf-in-flight")));
    assert.equal(fs.existsSync(run.output), false);
    if (mode === "interrupt") {
        run.child.kill("SIGINT");
        await delay(80);
    }
    if (mode === "crash") { run.child.kill("SIGKILL"); }
    else { fs.writeFileSync(run.release, "settle"); }
}

for (const mode of ["slow", "open", "write", "close", "write-close", "interrupt", "crash"]) {
    test(`packaged writer handles a ${mode} sink with explicit workspace ownership`,
        { skip: process.platform === "win32", timeout: 35000 }, async (context) => {
            const run = childRun(context, mode);
            await untilExists(run.ready);
            if (["slow", "interrupt", "crash"].includes(mode)) { await inspectStalledWriter(run, mode); }
            const result = await run.settled;
            if (mode === "crash") {
                assert.equal(result.signal, "SIGKILL");
                assert.equal(fs.existsSync(run.output), false);
                execFileSync(process.execPath, [cli, ...run.convert], { env: run.env });
                assert.deepEqual(fs.readdirSync(run.root), [], "the next run must clear the unfinished crash workspace");
                return;
            }
            assert.equal(result.stderr, "");
            const receipt = JSON.parse(result.stdout);
            assert.equal(fs.existsSync(run.output), mode === "slow");
            assert.equal(fs.readdirSync(run.root).length, mode.endsWith("close") ? 1 : 0);
            if (mode === "slow") {
                assert.equal(result.status, 0);
                assert.equal(Number(execFileSync("qpdf", ["--show-npages", run.output])), 1);
            } else if (mode === "interrupt") {
                assert.equal(receipt.state, "canceled");
            } else {
                assert.equal(receipt.documents[0].issues[0].code, "writer");
                assert.match(receipt.documents[0].issues[0].diagnostic.message, /Synthetic /u);
                if (mode === "write-close") {
                    assert.deepEqual(receipt.documents[0].issues.filter(({ code }) => code === "writer").map(({ diagnostic }) => diagnostic.message),
                        ["Synthetic destination device refused a write.", "Synthetic close acknowledgement was lost."]);
                }
            }
        });
}
