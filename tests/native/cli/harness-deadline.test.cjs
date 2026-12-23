"use strict";

const assert = require("node:assert/strict");
const { execFileSync, spawn } = require("node:child_process");
const { once } = require("node:events");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const { runChild, assertCompleted } = require("../../integration/lib/cli-diagnostics.cjs");
const { shellLiteral } = require("../../integration/lib/shell-literal.cjs");

const diagnostics = { context: "synthetic deadline control", cwd: process.cwd() };
const posix = { skip: process.platform === "win32" };
const STARTUP_TIMEOUT = 30000;

test("a deadline retains a late receipt but still fails the harness", posix, async () => {
    using folder = fs.mkdtempDisposableSync(path.join(os.tmpdir(), "iftp-deadline-"));
    const ready = path.join(folder.path, "ready");
    const child = await runChild(process.execPath, ["-e", `
        const hold = setInterval(() => {}, 1000);
        process.on("SIGTERM", () => {
            process.stdout.write('{"state":"canceled"}\\n');
            process.stderr.write('settled after SIGTERM\\n');
            process.exitCode = 1;
            clearInterval(hold);
        });
        require("node:fs").writeFileSync(process.argv[1], "");
    `, ready], { timeout: 1000, readiness: { file: ready, timeout: STARTUP_TIMEOUT } });
    assert.deepEqual([child.expired, child.escalated, child.status, child.signal], [true, false, 1, null]);
    assert.equal(child.stdout, '{"state":"canceled"}\n');
    assert.equal(child.stderr, "settled after SIGTERM\n");
    assert.throws(() => assertCompleted(child, diagnostics), /"expired": true/u);
    assert.doesNotThrow(() => assertCompleted({ ...child, expired: false }, diagnostics));
});

test("a child that ignores the deadline signal is escalated and reaped", posix, async () => {
    using folder = fs.mkdtempDisposableSync(path.join(os.tmpdir(), "iftp-deadline-"));
    const ready = path.join(folder.path, "ready");
    const child = await runChild(process.execPath, ["-e", `
        process.on("SIGTERM", () => process.stderr.write("ignoring SIGTERM\\n"));
        setInterval(() => {}, 1000);
        require("node:fs").writeFileSync(process.argv[1], "");
    `, ready], { timeout: 1000, grace: 1000, readiness: { file: ready, timeout: STARTUP_TIMEOUT } });
    assert.deepEqual([child.expired, child.escalated, child.drainExpired, child.status, child.signal],
        [true, true, false, null, "SIGKILL"]);
    assert.equal(child.stderr, "ignoring SIGTERM\n");
    if (process.platform !== "linux") {
        assert.equal(child.containment.mode, "direct-child");
        assert.throws(() => assertCompleted(child, diagnostics), /Detached descendants are not contained/u);
    }
});

test("a missing readiness signal fails at the bounded startup deadline", posix, async () => {
    using folder = fs.mkdtempDisposableSync(path.join(os.tmpdir(), "iftp-deadline-"));
    const ready = path.join(folder.path, "never-created");
    const child = await runChild(process.execPath, ["-e", "setInterval(() => {}, 1000)"],
        { timeout: 1000, readiness: { file: ready, timeout: 600 } });
    assert.equal(child.expired, false);
    assert.match(child.error.message, /did not become ready/u);
    assert.throws(() => assertCompleted(child, diagnostics), /startup deadline/u);
});

function stalledHeader(folder) {
    const header = path.join(folder, "vipsheader");
    const marker = path.join(folder, "tool.pid");
    const source = path.join(folder, "stall.png");
    const request = path.join(folder, "request.json");
    const actual = execFileSync("which", ["vipsheader"], { encoding: "utf8" }).trim();
    execFileSync("vips", ["black", source, "24", "24", "--bands", "3"]);
    fs.writeFileSync(header, `#!/bin/sh
for arg in "$@"; do
    case "$arg" in *stall.png)
        printf '%s\\n' "$$" > ${shellLiteral(`${marker}.new`)} &&
            mv ${shellLiteral(`${marker}.new`)} ${shellLiteral(marker)} || exit 1
        exec /bin/sleep 30
    ;; esac
done
exec ${shellLiteral(actual)} "$@"
`, { mode: 0o700 });
    const target = path.join(folder, "exact.pdf");
    fs.writeFileSync(request, JSON.stringify({ schemaVersion: 3, contract: "image-files-to-pdf/request/destination", inputs: [source], destination: { kind: "file", path: target } }));
    return { marker, request, target, env: { ...process.env, HOME: folder, IMAGE_FILES_TO_PDF_VIPSHEADER: header } };
}

test("Linux escalation reaps a detached native tool before an expired bundled CLI run settles", {
    skip: process.platform !== "linux"
}, async () => {
    using folder = fs.mkdtempDisposableSync(path.join(os.tmpdir(), "iftp-containment-"));
    const { env, marker, request, target } = stalledHeader(folder.path);
    const ignoreTerm = path.join(folder.path, "ignore-sigterm.cjs");
    fs.writeFileSync(ignoreTerm, `
        const on = process.on.bind(process);
        on("SIGTERM", () => {});
        process.on = (event, listener) => event === "SIGTERM" ? process : on(event, listener);
    `);
    const sibling = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore" });
    const siblingClosed = once(sibling, "close");
    try {
        const artifact = path.resolve(process.env.IFTP_TEST_CLI ?? path.resolve(__dirname, "../../../dist/Image-Files-to-PDF.cjs"));
        const result = await runChild(process.execPath, ["--require", ignoreTerm, artifact, "machine", "plan", "--request", request],
            { env, cwd: folder.path, timeout: 1000, grace: 350, readiness: { file: marker, timeout: STARTUP_TIMEOUT } });
        assert.ifError(result.error);
        const tool = Number(fs.readFileSync(marker, "ascii"));
        assert.ok(Number.isInteger(tool) && tool > 1);
        assert.deepEqual([result.expired, result.escalated, result.signal, result.drainExpired], [true, true, "SIGKILL", false]);
        assert.ok(result.containment.verified);
        assert.throws(() => process.kill(tool, 0), { code: "ESRCH" });
        assert.equal(sibling.exitCode, null);
        assert.equal(sibling.signalCode, null);
        assert.ok(sibling.kill(0));
        assert.ok(!fs.existsSync(target));
        assert.throws(() => assertCompleted(result, diagnostics), /"expired": true/u);
    } finally {
        sibling.kill();
        await siblingClosed;
    }
});
