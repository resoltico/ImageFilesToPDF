"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const { once } = require("node:events");
const { spawn, spawnSync, execFileSync } = require("node:child_process");
const { pngFixtures } = require("../../integration/lib/png-fixtures.cjs");

const CLI = path.resolve(process.env.IFTP_TEST_CLI ?? path.resolve(__dirname, "../../../dist/Image-Files-to-PDF.cjs"));
const TRANSPORT = path.resolve(__dirname, "../../../src/cli/transport.js");
const TIMEOUT = 30000;
const WINDOWS = process.platform === "win32";

function area(context) {
    const scratch = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "iftp-human-")));
    context.after(() => fs.rmSync(scratch, { recursive: true, force: true }));
    const root = path.join(scratch, "case");
    const home = path.join(scratch, "home");
    fs.mkdirSync(root);
    fs.mkdirSync(home);
    const env = { ...process.env, HOME: home, USERPROFILE: home, LOCALAPPDATA: home,
        XDG_STATE_HOME: home, XDG_CONFIG_HOME: home };
    return { root, home, env };
}

function cli(env, ...args) {
    const run = spawnSync(process.execPath, [CLI, ...args], { env, encoding: "utf8", timeout: TIMEOUT });
    assert.ifError(run.error);
    assert.equal(run.signal, null);
    return run;
}

function image(directory, name) {
    const file = path.join(directory, name);
    fs.writeFileSync(file, pngFixtures().still);
    return file;
}

test("human plan lists effective settings, directory targets, duplicates and skips and escapes diagnostic text", (context) => {
    const { root, env } = area(context);
    const album = path.join(root, "album");
    const nested = path.join(album, "nested");
    const output = path.join(root, "output");
    const config = path.join(root, "settings.json");
    fs.mkdirSync(nested, { recursive: true });
    fs.mkdirSync(output);
    const first = image(album, "photo2\u202e.png");
    const second = image(album, "photo10.png");
    const missing = path.join(root, "missing.png");
    const remote = "https://invalid.invalid/photo\u202e.png";
    fs.writeFileSync(config, JSON.stringify({ paperSize: "A4", orientation: "Landscape",
        quality: 92, resolutionLimit: 144, imageMetadata: "strip", background: "#102030" }));
    const run = cli(env, "plan", "--output-dir", output, "--settings", config, "--paper-size", "Letter", "--quality", "17",
        album, first, remote, missing);
    const escaped = `${path.join(album, "photo2")}\\u{202e}.png`;
    const firstTarget = path.join(output, "photo2.pdf");
    assert.equal(run.status, 1, run.stdout + run.stderr);
    assert.equal(run.stdout, [
        "Plan includes 2 PDFs.", "Effective page settings", "  Image metadata — strip",
        "  Paper size — Letter", "  Orientation — Landscape", "  Maximum resolution — 144 ppi",
        "  JPEG quality — 17 (JPEG re-encoding only)", "  Page background — #102030", "Destination", "  PDF files — separate",
        `Estimated PDF in the selected folder: ${firstTarget}\nThe available claim strategy will be checked when saving.\nExisting names may get a number. If saving fails, the app tries Downloads.`, `  ${escaped}`,
        `Estimated PDF in the selected folder: ${path.join(output, "photo10.pdf")}\nThe available claim strategy will be checked when saving.\nExisting names may get a number. If saving fails, the app tries Downloads.`, `  ${second}`,
        `Duplicate ${escaped} (using ${escaped}).`, `Skipped ${nested} — Subfolder scanning is disabled.`, ""
    ].join("\n"));
    assert.equal(run.stderr, [
        "Some requested inputs were refused. Correct the inputs or explicitly allow partial conversion.",
        "Not included from your selection:",
        "https://invalid.invalid/photo\\u{202e}.png: Remote URLs are not supported; download the file first.",
        `${missing}: No file or folder exists at this path.`, ""
    ].join("\n"));
    assert.deepEqual(fs.readdirSync(output), []);
    assert.deepEqual(fs.readdirSync(root).sort(), ["album", "output", "settings.json"]);
});

test("invalid human requests report on standard error with empty standard output", (context) => {
    const { root, env } = area(context);
    const args = ["--output", path.join(root, "new.pdf"), "--orientation", "sideways", path.join(root, "image.png")];
    for (const verb of ["plan", "convert"]) {
        const run = cli(env, verb, ...args);
        assert.equal(run.status, 2);
        assert.equal(run.stdout, "");
        assert.equal(run.stderr, "--orientation must be one of: Portrait, Landscape.\n");
    }
    const usage = cli(env, "convert", "--bogus");
    assert.equal(usage.status, 2);
    assert.equal(usage.stdout, "");
    assert.match(usage.stderr, /^Unknown option --bogus\./u);
    assert.deepEqual(fs.readdirSync(root), []);
});

test("human planning distinguishes a control from literal escape spelling while machine paths remain raw", { skip: WINDOWS }, (context) => {
    const { root, env } = area(context);
    const control = image(root, "row\n.png");
    const literal = image(root, "row\\u{a}.png");
    const mixed = image(root, "אב-regular.png");
    const target = path.join(root, "result\n.pdf");
    const args = ["--output", target, "--order", "given", control, literal, mixed];
    const human = cli(env, "plan", ...args);
    assert.equal(human.status, 0, human.stderr);
    assert.ok(human.stdout.includes(`  ${root}/row\\u{a}.png\n  ${root}/row\\\\u{a}.png\n  \u2068${mixed}\u2069\n`));
    fs.writeFileSync(target, "occupied fixture");
    const occupied = cli(env, "plan", ...args);
    assert.equal(occupied.status, 1);
    assert.equal(occupied.stderr, `The requested PDF destination is occupied: ${root}/result\\u{a}.pdf.\n`);
    const request = path.join(root, "request.json");
    fs.writeFileSync(request, JSON.stringify({ schemaVersion: 2, contract: "image-files-to-pdf/request/destination", inputs: [control, literal, mixed],
        order: "given", destination: { kind: "file", path: target } }));
    const machine = cli(env, "machine", "plan", "--request", request);
    assert.equal(machine.status, 1);
    const receipt = JSON.parse(machine.stdout);
    assert.deepEqual(receipt.plan.documents, [{ target: { kind: "exact-file", path: target, occupancy: "occupied", claimHint: "unknown" }, sources: [control, literal, mixed] }]);
    assert.equal(receipt.issues[0].params.path, target);
});

test("observed directory occupation is advisory and conversion numbers the occupied name", (context) => {
    const { root, env } = area(context);
    const inputs = [image(root, "front.png"), image(root, "rear.png")];
    const output = path.join(root, "out");
    fs.mkdirSync(output);
    const request = path.join(root, "request.json");
    fs.writeFileSync(request, JSON.stringify({ schemaVersion: 2, contract: "image-files-to-pdf/request/destination", inputs,
        destination: { kind: "directory", path: output } }));
    assert.equal(cli(env, "machine", "plan", "--request", request).status, 0);
    const target = path.join(output, "front.pdf");
    fs.writeFileSync(target, "occupied fixture");
    const after = cli(env, "machine", "plan", "--request", request);
    const warning = JSON.parse(after.stdout);
    assert.deepEqual([after.status, warning.schemaVersion, warning.state, warning.issues], [0, 3, "complete", []]);
    assert.deepEqual(warning.plan.documents.map((document) => document.target), [
        { kind: "exact-directory", path: target, occupancy: "occupied", claimHint: "unknown" },
        { kind: "exact-directory", path: path.join(output, "rear.pdf"), occupancy: "available", claimHint: "unknown" }
    ]);
    const human = cli(env, "plan", "--output-dir", output, ...inputs);
    assert.equal(human.status, 0);
    assert.match(human.stdout, /This path is currently occupied[.]\nThe available claim strategy will be checked when saving[.]\nExisting names may get a number[.]/u);
    assert.equal(human.stderr, "");
    const converted = cli(env, "machine", "convert", "--request", request);
    assert.equal(converted.status, 0, converted.stdout + converted.stderr);
    const result = JSON.parse(converted.stdout);
    assert.deepEqual(result.documents.map(({ output: file }) => path.basename(file)), ["front 2.pdf", "rear.pdf"]);
    assert.deepEqual(result.issues, []);
    assert.equal(fs.readFileSync(target, "utf8"), "occupied fixture");
    assert.deepEqual(fs.readdirSync(output).sort(), ["front 2.pdf", "front.pdf", "rear.pdf"]);
});

test("a human plan that cannot write to standard output exits with failure", { timeout: TIMEOUT }, async (context) => {
    const { root, env } = area(context);
    const source = image(root, "image.png");
    const target = path.join(root, "planned.pdf");
    const args = ["plan", "--output", target, source];
    const control = cli(env, ...args);
    assert.equal(control.status, 0, control.stderr);
    assert.ok(control.stdout.includes(`Exact PDF destination: ${target}\n`));
    assert.equal(control.stderr, "");
    const child = spawn(process.execPath, [CLI, ...args], { env, stdio: ["ignore", "pipe", "pipe"] });
    context.after(() => { if (child.exitCode === null && child.signalCode === null) { child.kill(); } });
    const closed = once(child, "close");
    child.stdout.destroy();
    child.stderr.resume();
    assert.deepEqual(await closed, [1, null]);
    assert.ok(!fs.existsSync(target));
});

test("a missing destination is refused without producing a plan", (context) => {
    const { root, env } = area(context);
    const source = image(root, "image.png");
    const target = path.join(root, "missing", "planned.pdf");
    const result = cli(env, "plan", "--output", target, source, source);
    assert.equal(result.status, 2, result.stderr);
    assert.equal(result.stdout, "");
    assert.match(result.stderr, /^The destination folder does not exist:/u);
    const conversion = cli(env, "convert", "--output", target, source);
    assert.equal(conversion.status, 2, conversion.stderr + conversion.stdout);
    assert.equal(conversion.stderr, "");
    assert.match(conversion.stdout, /^No PDF was created\. The destination folder does not exist:/u);
    assert.deepEqual(fs.readdirSync(root), ["image.png"]);
});

test("the saved Unicode path can be copied from redirected human output", (context) => {
    const { root, env } = area(context);
    const source = image(root, "image.png");
    const target = path.join(root, "été.pdf");
    const run = cli(env, "convert", "--output", target, source);
    assert.equal(run.status, 0, run.stderr);
    const [headline, heading, saved, elapsed, trailing] = run.stdout.split("\n");
    assert.deepEqual([headline, heading], ["Created 1 PDF.", "Saved to:"]);
    assert.equal(saved, target);
    assert.match(elapsed, /^Elapsed: \d/u);
    assert.equal(trailing, "");
    assert.equal(run.stderr, "");
    assert.ok(fs.existsSync(saved), "the copied stdout line opens the saved PDF");
    assert.equal(execFileSync("qpdf", ["--show-npages", saved], { encoding: "utf8" }).trim(), "1");
});

test("a native preparation refusal names the source and produces no PDF", { skip: WINDOWS }, (context) => {
    const { root, env } = area(context);
    const source = image(root, "image\u202e.png");
    const target = path.join(root, "report.pdf");
    const nativeVips = execFileSync("/bin/sh", ["-c", "command -v vips"], { encoding: "utf8" }).trim();
    const wrapper = path.join(root, "vips");
    const marker = path.join(root, "decoder-failed");
    fs.writeFileSync(wrapper, `#!/bin/sh
case "$1:$2" in
    thumbnail:*/input-0*)
        printf '%s\\n' 'Preparation was attempted' > "$IFTP_DECODER_MARKER"
        printf '%s\\n' 'Synthetic decoder refusal' >&2
        exit 42
        ;;
esac
exec "$IFTP_NATIVE_VIPS" "$@"
`, { mode: 0o700 });
    const run = cli({ ...env, IMAGE_FILES_TO_PDF_VIPS: wrapper, IFTP_NATIVE_VIPS: nativeVips, IFTP_DECODER_MARKER: marker },
        "convert", "--output", target, source);
    const escaped = `${path.join(root, "image")}\\u{202e}.png`;
    assert.equal(run.status, 1, run.stdout + run.stderr);
    assert.match(run.stdout, /^Finished with issues\.\nNo PDF was created\.\n1 PDF failed\.\nElapsed: \d/u);
    assert.equal(run.stderr, `Could not convert:\n${escaped}: Command failed while normalizing the image.\n`);
    assert.equal(fs.readFileSync(marker, "utf8"), "Preparation was attempted\n");
    assert.ok(!fs.existsSync(target));
});

test("human conversion reports its recovery without reporting a foreign workspace", {
    skip: WINDOWS || process.getuid?.() === 0
}, (context) => {
    const { root, home, env } = area(context);
    const sourceFolder = path.join(root, "readonly");
    const state = process.platform === "darwin"
        ? path.join(home, "Library", "Application Support", "Image Files to PDF", "Workspaces")
        : path.join(home, "image-files-to-pdf", "workspaces");
    const retained = path.join(state, "run-writer");
    fs.mkdirSync(retained, { recursive: true, mode: 0o700 });
    fs.writeFileSync(path.join(retained, "command-in-flight"), "Synthetic writer guard\n");
    fs.mkdirSync(sourceFolder);
    const source = image(sourceFolder, "image.png");
    const bytes = fs.readFileSync(source);
    fs.chmodSync(sourceFolder, 0o500);
    const run = (() => {
        try {
            assert.throws(() => fs.writeFileSync(path.join(sourceFolder, "control"), ""), { code: "EACCES" });
            return cli(env, "convert", "--beside-sources", source);
        } finally { fs.chmodSync(sourceFolder, 0o700); }
    })();
    assert.deepEqual(fs.readdirSync(sourceFolder), ["image.png"]);
    assert.equal(run.status, 1, run.stdout + run.stderr);
    const lines = run.stdout.split("\n");
    assert.equal(lines[0], "Finished with issues.");
    assert.doesNotMatch(run.stdout, /^1 PDF recovered\.$/mu);
    const recovery = lines[lines.indexOf("Saved elsewhere:") + 1];
    assert.equal(path.dirname(path.dirname(recovery)), state);
    assert.match(lines.at(-2), /^Elapsed: \d/u);
    assert.ok(!run.stderr.includes(retained), run.stderr);
    assert.ok(fs.existsSync(path.join(retained, "command-in-flight")));
    assert.equal(execFileSync("qpdf", ["--show-npages", recovery], { encoding: "utf8" }).trim(), "1");
    assert.deepEqual(fs.readFileSync(source), bytes);
});

// Attach only stderr to a real POSIX terminal so user output remains a pipe.
// Dropping the master simulates the terminal disappearing without sending Stop.
const PTY_DRIVER = String.raw`
import json, os, pty, select, subprocess, sys, time

def through_line(terminal, final_line):
    observed = bytearray()
    deadline = time.monotonic() + 10
    while final_line not in observed:
        ready, _, _ = select.select([terminal], [], [], max(0, deadline - time.monotonic()))
        assert ready, f"Terminal did not reach {final_line!r}: {observed!r}"
        data = os.read(terminal, 4096)
        assert data, f"Terminal closed early: {observed!r}"
        observed.extend(data)
    return observed

mode, *command = sys.argv[1:]
master, slave = pty.openpty()
child = subprocess.Popen(command, stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=slave)
os.close(slave)
try:
    if mode == "disconnect":
        assert through_line(master, b"Checking required tools\r\n") == b"Checking required tools\r\n"
        os.close(master)
        master = None
    child.stdin.write(b"continue\n")
    child.stdin.flush()
    observed = bytearray() if master is None else through_line(master, b"Saving PDF\r\n")
    output, _ = child.communicate(timeout=10)
    print(json.dumps([child.returncode, output.decode(), observed.decode().replace("\r\n", "\n")]))
finally:
    if master is not None:
        os.close(master)
    if child.poll() is None:
        child.kill()
        child.communicate()
`;

const SINK_DRIVER = String.raw`
const { terminalProgress } = require(process.argv[2]);
const sink = terminalProgress();
sink.start(2);
sink.report({ phase: "progressCheckingTools" });
process.stdin.once("data", () => {
    sink.pause();
    sink.report({ phase: "progressPreparing", detail: { index: 1, total: 2, name: "photo\u202e.png" } });
    setImmediate(() => {
        sink.report({ phase: "progressPreparing", detail: { index: 2, total: 2, name: "other.png" } });
        sink.report({ phase: "progressSavingPdf" });
        sink.close();
        process.stdout.write("Conversion reporting continues\n");
    });
});
`;

test("the human terminal sink prints phase changes, escapes details and tolerates a disconnected terminal", {
    skip: WINDOWS, timeout: TIMEOUT
}, (context) => {
    const { root, env } = area(context);
    const script = path.join(root, "terminal.cjs");
    fs.writeFileSync(script, SINK_DRIVER);
    for (const [mode, terminal, expected] of [
        ["open", "dumb", "Checking required tools\nPreparing · 1 of 2 — photo\\u{202e}.png\nSaving PDF\n"],
        ["open", "xterm", "\r\x1b[2KChecking required tools\n\r\x1b[2KPreparing · 1 of 2 — photo\\u{202e}.png\r\x1b[2KPreparing · 2 of 2 — other.png\r\x1b[2KSaving PDF\n"],
        ["disconnect", "dumb", ""]
    ]) {
        const run = spawnSync("python3", ["-c", PTY_DRIVER, mode, process.execPath, script, TRANSPORT],
            { env: { ...env, TERM: terminal }, encoding: "utf8", timeout: TIMEOUT });
        assert.ifError(run.error);
        assert.equal(run.status, 0, run.stderr);
        assert.deepEqual(JSON.parse(run.stdout), [0, "Conversion reporting continues\n", expected]);
    }
});

test("repeated empty folders account for every operand without claiming an admitted image", (context) => {
    const { root, env } = area(context);
    const empty = path.join(root, "empty");
    fs.mkdirSync(empty);
    const output = path.join(root, "untouched.pdf");
    const args = ["plan", "--output", output, empty, empty, empty];
    const human = cli(env, ...args);
    assert.equal(human.status, 1);
    assert.equal(human.stdout.split("Only the first selection was considered.").length, 3);
    assert.doesNotMatch(human.stdout, /\(using /u);
    const request = path.join(root, "request.json");
    fs.writeFileSync(request, JSON.stringify({ schemaVersion: 2, contract: "image-files-to-pdf/request/destination", inputs: [empty, empty, empty], destination: { kind: "file", path: output } }));
    for (const operation of ["plan", "convert"]) {
        const machine = cli(env, "machine", operation, "--request", request);
        assert.equal(machine.status, 1);
        const receipt = JSON.parse(machine.stdout);
        assert.deepEqual(receipt.duplicates, Array.from({ length: 2 }, () => ({ path: empty, admitted: empty, kind: "folder" })));
        assert.deepEqual(receipt.rejected.map(({ code }) => code), ["empty-folder"]);
        assert.ok(receipt.issues.some(({ code }) => code === "no-images"));
    }
    assert.ok(!fs.existsSync(output));
});

test("the reporting entry point renders the chosen locale without changing the machine receipt", async () => {
    const { Buffer } = require("node:buffer");
    const { Writable } = require("node:stream");
    const { report } = require("../../../src/cli/transport.js");
    const envelope = { state: "incomplete", documents: [], rejected: [], issues: [], diagnostics: [], elapsedMs: 123456 * 60000 };
    const produce = async (machine, locale) => {
        const chunks = [];
        const output = new Writable({ write(chunk, encoding, done) { chunks.push(chunk); done(); } });
        await report({ operation: "convert", machine, locale }, envelope, output, output);
        return Buffer.concat(chunks).toString();
    };
    assert.match(await produce(false, "en-IN"), /1,23,456 minutes/u);
    assert.match(await produce(false, "fr-FR"), /123,456 minutes/u);
    assert.equal(await produce(true, "en-IN"), await produce(true, "fr-FR"));
    assert.equal(JSON.parse(await produce(true, "en-IN")).elapsedMs, envelope.elapsedMs);
});

test("human reporting escapes a diagnostic without template parameters", async () => {
    const { Writable } = require("node:stream");
    const { report } = require("../../../src/cli/transport.js");
    const chunks = [];
    const output = new Writable({
        write(chunk, encoding, done) { chunks.push(chunk.toString("utf8")); done(); }
    });
    const outcome = { state: "incomplete", documents: [], rejected: [], diagnostics: [],
        issues: [{ code: "fault", stage: "setup", message: "Invalid\u001b[0m output." }] };
    await report({ operation: "plan", machine: false, locale: "en-US" }, outcome, output, output);
    assert.match(chunks.join(""), /Invalid\\u\{1b\}\[0m output\./u);
});

test("an existing folder at the PDF path is named as the reason no PDF was created", (context) => {
    const { root, env } = area(context);
    const source = image(root, "image.png");
    const target = path.join(root, "report.pdf");
    fs.mkdirSync(target);
    const result = cli(env, "convert", "--output", target, source);
    assert.equal(result.status, 1, result.stderr + result.stdout);
    assert.equal(result.stdout.split("\n")[0], `No PDF was created. A folder already exists at ${target}.`);
    assert.equal(result.stderr, "");
    assert.deepEqual(fs.readdirSync(target), []);
});
