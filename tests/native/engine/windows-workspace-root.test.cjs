"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const { execFileSync, spawn } = require("node:child_process");
const { once } = require("node:events");
const { setTimeout } = require("node:timers/promises");
const { windowsNative } = require("../../../src/engine/platform/win32.js");
const helperScript = require("../../../src/engine/platform/windows-helper.js");
const { windowsHelperArgs } = require("../../../src/engine/platform/windows-helper.js");
const { inspectModule } = require("../../unit/ports/inspect-module.cjs");

const onWindows = process.platform === "win32";

function powershell() {
    return path.join(process.env.SystemRoot, "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
}

function temporary(context) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "iftp-atomic-root-"));
    context.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    return dir;
}

function helper(context) {
    const native = windowsNative({ stopped: () => false });
    context.after(() => native.close());
    return native;
}

function literal(pathname) { return `'${pathname.replaceAll("'", "''")}'`; }

function command(script) {
    return execFileSync(powershell(), ["-NoProfile", "-NonInteractive", "-Command", script], { encoding: "utf8" }).trim();
}

// Allow the compiler to start in a slow guest; native.close() still enforces the production shutdown timeout.
test("Windows accepts a PowerShell helper that answers and takes more than one second to exit after EOF",
    { skip: !onWindows, timeout: 60000 }, async (context) => {
        const { WINDOWS_HELPER } = inspectModule(require.resolve("../../../src/engine/platform/windows-helper.js"), ["WINDOWS_HELPER"]);
        const marker = path.join(temporary(context), "after-eof");
        const slowExit = windowsHelperArgs(`${WINDOWS_HELPER}\n[Threading.Thread]::Sleep(1500)\n[IO.File]::WriteAllText(${literal(marker)}, 'finished')\n`);
        context.mock.method(helperScript, "windowsHelperArgs", () => slowExit);
        const { windowsNative: start } = inspectModule(require.resolve("../../../src/engine/platform/win32.js"), ["windowsNative"]);
        const native = start({ stopped: () => false });
        try {
            assert.match(await native.startTime(process.pid), /^\d+$/u);
        } finally { await native.close(); }
        assert.equal(fs.readFileSync(marker, "utf8"), "finished");
    });

function acl(root) {
    // Windows PowerShell can inherit PowerShell 7's module path in CI.
    // Read the ACL through .NET without loading a shell module.
    return command(`[IO.Directory]::GetAccessControl(${literal(root)}).GetSecurityDescriptorSddlForm('Access, Owner, Group')`);
}

test("Windows verifies existing private roots across helper instances and refuses foreign ACLs and reparse points without changing them",
    { skip: !onWindows }, async (context) => {
        const temp = temporary(context);
        const first = helper(context), second = helper(context);
        const root = path.join(temp, "private");
        assert.deepEqual(await Promise.all([first.privateDirectory(root), second.privateDirectory(root)]), [true, true]);
        const descriptor = acl(root);
        assert.match(descriptor, /D:P[A-Z]*\(A;OICI;FA;;;/u);
        assert.equal(await second.privateDirectory(root), true);
        assert.equal(acl(root), descriptor);
        const nonprivate = path.join(temp, "nonprivate");
        fs.mkdirSync(nonprivate);
        const inherited = acl(nonprivate);
        await assert.rejects(first.privateDirectory(nonprivate), (error) => /not private/u.test(error.diagnostic.diagnostic));
        assert.equal(acl(nonprivate), inherited);
        const junction = path.join(temp, "junction");
        fs.symlinkSync(root, junction, "junction");
        await assert.rejects(second.privateDirectory(junction), (error) => /reparse point/u.test(error.diagnostic.diagnostic));
        assert.equal(acl(root), descriptor);
    });

function interruptionArgs(marker) {
    const { WINDOWS_HELPER } = inspectModule(require.resolve("../../../src/engine/platform/windows-helper.js"), ["WINDOWS_HELPER"]);
    const point = "    [ImageFilesToPDFNative]::EnsureDirectory($p, $descriptor.GetSecurityDescriptorBinaryForm())";
    assert.ok(WINDOWS_HELPER.includes(point));
    const pause = `\n    [IO.File]::WriteAllText(${literal(marker)}, 'created')\n    Start-Sleep -Seconds 90`;
    return windowsHelperArgs(WINDOWS_HELPER.replace(point, point + pause));
}

test("Windows can resume after the creating process is interrupted before privacy verification", { skip: !onWindows, timeout: 60000 }, async (context) => {
    const temp = temporary(context);
    const root = path.join(temp, "interrupted");
    const marker = path.join(temp, "after-create");
    const child = spawn(powershell(), interruptionArgs(marker), { windowsHide: true });
    const closed = once(child, "close");
    context.after(() => { child.kill(); child.stdin.destroy(); });
    child.stdout.resume();
    child.stderr.resume();
    child.stdin.end(`${JSON.stringify({ type: "privateDirectory", path: root })}\n`);
    const until = Date.now() + 40000;
    while (!fs.existsSync(marker) && child.exitCode === null && Date.now() < until) { await setTimeout(50); }
    assert.ok(fs.existsSync(marker), "the creating helper reached the checkpoint");
    assert.ok(child.kill());
    await closed;
    const descriptor = acl(root);
    assert.equal(await helper(context).privateDirectory(root), true);
    assert.equal(acl(root), descriptor);
});
