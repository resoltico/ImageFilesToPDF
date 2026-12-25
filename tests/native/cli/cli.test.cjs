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
const { execFileSync, spawn } = require("node:child_process");
const { deflateSync } = require("node:zlib");
const { VERSION } = require("../../../src/core/product.js");
const { deflateTiff } = require("../../integration/lib/damaged-samples.cjs");
const { parseReceipt } = require("../../integration/lib/receipt.cjs");

const CLI = path.resolve(__dirname, "../../../src/cli/entry.js");
const PRELOAD = path.resolve(__dirname, "../faults/preload.cjs");

function run(args, { entry = CLI, fault, closeOutput = false, env = {}, cwd, timeout } = {}) {
    const child = spawn(process.execPath, [...(fault ? ["--require", PRELOAD] : []), entry, ...args], {
        cwd, timeout, stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, ...env, ...(fault ? { IFTP_TEST_FAULT: fault } : {}) }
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
    const receipt = parseReceipt(result.stdout);
    assert.equal(receipt.state, "invalid-request");
    return receipt.issues[0];
}

const fallbackFault = process.platform === "linux" ? "link-unsupported" : "exclusive-rename-unsupported";
for (const fault of [fallbackFault, "deny-destination-staging", "deny-staging-open", "deny-staging-write"]) {
    test(`exclusive create publishes after ${fault}`, async (context) => {
        const { folder, file } = requestFile(context);
        const home = path.join(folder, "home");
        const local = path.join(home, "local");
        fs.mkdirSync(local, { recursive: true });
        fs.mkdirSync(path.join(home, "Downloads"));
        const output = path.join(folder, "output");
        fs.mkdirSync(output);
        const source = path.join(folder, "photo.png");
        fs.writeFileSync(source, require("../../integration/lib/png-fixtures.cjs").pngFixtures().still);
        const occupied = path.join(output, "photo.pdf");
        fs.writeFileSync(occupied, "preexisting file");
        fs.writeFileSync(file, JSON.stringify({
            schemaVersion: 3, contract: "image-files-to-pdf/request/page-layout", inputs: [source],
            destination: { kind: "directory", path: output }
        }));
        const witness = path.join(folder, "staging-witness");
        const result = await run(["machine", "convert", "--request", file], {
            entry: process.env.IFTP_TEST_CLI ?? CLI,
            fault,
            env: { HOME: home, USERPROFILE: home, LOCALAPPDATA: local, XDG_DATA_HOME: local, XDG_STATE_HOME: local, XDG_CONFIG_HOME: local, IFTP_TEST_WITNESS: witness }, timeout: 60000
        });
        assert.equal(result.status, 0, result.stderr + result.stdout);
        const receipt = parseReceipt(result.stdout);
        assert.equal(receipt.state, "complete");
        const [document] = receipt.documents;
        assert.equal(document.state, "saved");
        assert.deepEqual(document.diagnostics, [{ kind: "publication-strategy", strategy: "exclusive-create" }]);
        assert.equal(path.basename(document.output), "photo 2.pdf");
        assert.equal(fs.readFileSync(occupied, "utf8"), "preexisting file");
        assert.deepEqual(fs.readdirSync(output).sort(), ["photo 2.pdf", "photo.pdf"]);
        execFileSync("qpdf", ["--check", document.output], { stdio: "pipe" });
        assert.equal(fs.existsSync(witness), fault !== fallbackFault);
    });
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

test("request validation refuses syntax, a repeated BOM, missing paths, and directories", async (context) => {
    for (const [content, code] of [["[1,", "request-json"], ["\uFEFF\uFEFF{}", "request-json"], ["[]", "request-object"]]) {
        const { file } = requestFile(context, content);
        assert.equal((await refusal(file, 2)).code, code);
    }
    const { file, folder } = requestFile(context);
    const missing = await refusal(file, 2);
    assert.equal(missing.code, "request-unreadable");
    assert.equal(missing.message, `The JSON file does not exist: ${missing.params.path}.`);
    assert.equal(path.basename(missing.params.path), "settings.json");
    assert.equal((await refusal(path.join(folder, "absent", "request.json"), 2)).code, "request-unreadable");
    assert.equal((await refusal(folder, 2)).code, "request-not-regular");
    const single = requestFile(context, "\uFEFF{}");
    assert.equal((await refusal(single.file, 2)).code, "request-version");
});

test("settings files distinguish missing envelope fields, unsupported versions and extra fields", async (context) => {
    const { file, folder } = requestFile(context);
    const cases = [
        [{ settings: {} }, /Wrap the page settings in a settings object alongside a schemaVersion of 1\./u],
        [{ schemaVersion: 1 }, /Wrap the page settings in a settings object alongside a schemaVersion of 1\./u],
        [{ schemaVersion: 2, settings: {} }, /Use settings file schema version 1\./u],
        [{ schemaVersion: 1, settings: {}, extra: true }, /Unknown settings file field "extra"\./u]
    ];
    for (const [envelope, diagnostic] of cases) {
        fs.writeFileSync(file, JSON.stringify(envelope));
        const result = await run(["plan", "--beside-sources", "--settings", file, "absent.png"], { cwd: folder });
        assert.equal(result.status, 2, result.stderr + result.stdout);
        assert.equal(result.stdout, "");
        assert.match(result.stderr, diagnostic);
    }
});

test("command-line settings distinguish an invalid decimal from an incomplete paper choice", async (context) => {
    const { folder } = requestFile(context);
    const args = ["plan", "--beside-sources", "--paper-size", "Custom", "absent.png"];
    const cases = [
        [["--custom-width-mm", "127.1255", "--custom-height-mm", "200"],
            /^--custom-width-mm must be from .* mm with at most three decimal places\. Use a dot \(\.\), as in 127\.125\.\n$/u],
        [["--quality", "82.5"], /^--quality must be a whole number from 1 to 100\.\n$/u],
        [["--orientation", "Sideways"], /^--orientation must be one of: Portrait, Landscape, Auto\.\n$/u],
        [[], /^Custom paper width is required for Custom\.\nCustom paper height is required for Custom\.\n$/u]
    ];
    for (const [flags, diagnostic] of cases) {
        const result = await run([...args, ...flags], { cwd: folder });
        assert.equal(result.status, 2, result.stderr + result.stdout);
        assert.equal(result.stdout, "");
        assert.match(result.stderr, diagnostic);
    }
});

test("machine receipts report the supplied build identity and default to source without it", async (context) => {
    const { folder, file } = requestFile(context, "{}");
    const entry = path.join(folder, "identified.cjs");
    const build = "fixture/identified-build";
    // The released bundle replaces this global at compile time; use the source entry to exercise the fallback as well.
    fs.writeFileSync(entry, `globalThis.iftpWireIdentity = ${JSON.stringify(build)};\nrequire(${JSON.stringify(CLI)});\n`);
    for (const [runner, expected] of [[CLI, "source"], [entry, build]]) {
        const result = await run(["machine", "plan", "--request", file], { entry: runner });
        assert.equal(result.status, 2, result.stderr + result.stdout);
        assert.equal(result.stderr, "");
        const receipt = parseReceipt(result.stdout);
        assert.equal(receipt.issues[0].code, "request-version");
        assert.equal(receipt.provenance.build, expected);
    }
});

test("machine help aliases print usage as text", async () => {
    for (const option of ["--help", "-h", "help"]) {
        const result = await run(["machine", option]);
        assert.equal(result.status, 0, result.stdout + result.stderr);
        assert.match(result.stdout, /^Usage$/mu);
        assert.equal(result.stderr, "");
    }
});

test("a usable explicit tool reports unexpected observation faults separately from missing executables", {
    skip: process.platform === "win32"
}, async (context) => {
    const { folder } = requestFile(context);
    const source = path.join(folder, "input.png");
    fs.writeFileSync(source, require("../../integration/lib/png-fixtures.cjs").pngFixtures().still);
    const executable = execFileSync("sh", ["-c", "command -v vipsheader"], { encoding: "utf8" }).trim();
    const entry = path.resolve(process.env.IFTP_TEST_CLI ?? path.resolve(__dirname, "../../../dist/Image-Files-to-PDF.cjs"));
    const options = { entry, env: { IMAGE_FILES_TO_PDF_VIPSHEADER: executable }, timeout: 30000 };
    const request = path.join(folder, "request.json");
    fs.writeFileSync(request, JSON.stringify({ schemaVersion: 3, contract: "image-files-to-pdf/request/page-layout", inputs: [source], destination: { kind: "beside-sources", mode: "combined" } }));
    const args = ["machine", "plan", "--request", request];
    const working = await run(args, options);
    assert.equal(working.status, 0, working.stderr + working.stdout);
    assert.equal(parseReceipt(working.stdout).plan.documents.length, 1);
    const unavailable = await run(args, { ...options, env: { IMAGE_FILES_TO_PDF_VIPSHEADER: path.join(folder, "missing") } });
    assert.equal(unavailable.status, 3, unavailable.stderr + unavailable.stdout);
    assert.equal(parseReceipt(unavailable.stdout).issues[0].code, "override-invalid");
    const failed = await run(args, { ...options, fault: "executable-stat-fails" });
    assert.equal(failed.status, 3, failed.stderr + failed.stdout);
    const receipt = parseReceipt(failed.stdout);
    assert.equal(receipt.plan, null);
    assert.deepEqual(receipt.issues.map(({ code, message: text }) => [code, text]), [["fault", "Injected: executable observation failed."]]);
    assert.deepEqual(fs.readdirSync(folder).sort(), ["input.png", "request.json"]);
});

test("malformed request shapes and timestamps produce machine refusals before planning", async (context) => {
    const { file, folder } = requestFile(context);
    const entry = path.resolve(process.env.IFTP_TEST_CLI ?? path.resolve(__dirname, "../../../dist/Image-Files-to-PDF.cjs"));
    const base = { schemaVersion: 3, contract: "image-files-to-pdf/request/page-layout", destination: { kind: "beside-sources", mode: "combined" }, inputs: ["dummy.png"] };
    const cases = [
        [[], "request-object", "request"],
        [0, "request-object", "request"],
        [null, "request-object", "request"],
        [{ ...base, inputs: undefined }, "request-inputs", "inputs"],
        [{ ...base, inputs: "dummy.png" }, "request-inputs", "inputs"],
        [{ ...base, destination: null }, "request-destination", "destination"],
        [{ ...base, destination: { ...base.destination, timestamp: "not-a-timestamp" } }, "timestamp", "destination.timestamp"]
    ];
    const state = path.join(folder, "state");
    for (const [request, code, field] of cases) {
        fs.writeFileSync(file, JSON.stringify(request));
        const result = await run(["machine", "plan", "--request", file], { entry, timeout: 60000, cwd: folder,
            env: { HOME: state, USERPROFILE: state, LOCALAPPDATA: state, XDG_STATE_HOME: state } });
        assert.equal(result.status, 2, result.stderr + result.stdout);
        assert.equal(result.stderr, "");
        const receipt = parseReceipt(result.stdout);
        assert.equal(receipt.state, "invalid-request");
        assert.equal(receipt.plan, null);
        assert.deepEqual(receipt.issues.map((issue) => [issue.code, issue.stage, issue.field]), [[code, "request", field]]);
        assert.deepEqual(fs.readdirSync(folder), [path.basename(file)]);
    }
});

test("a request file that cannot be read is called unreadable", { skip: process.platform === "win32" || process.getuid?.() === 0 }, async (context) => {
    const { file, folder } = requestFile(context, "{}");
    const deniedFolder = path.join(folder, "denied");
    fs.mkdirSync(deniedFolder);
    fs.chmodSync(file, 0o000);
    const denied = await refusal(file, 2);
    assert.equal(denied.code, "request-unreadable");
    assert.equal(denied.message, `The JSON file could not be read: ${denied.params.path}.`);
    fs.chmodSync(deniedFolder, 0o000);
    try {
        const parentDenied = await refusal(path.join(deniedFolder, "inside", "settings.json"), 2);
        assert.equal(parentDenied.code, "request-unreadable");
        assert.match(parentDenied.message, /^The JSON file could not be read:/u);
    } finally { fs.chmodSync(deniedFolder, 0o700); }
});

test("a request file replaced between its check and its opening is refused", async (context) => {
    const { file } = requestFile(context, "{}");
    assert.equal((await refusal(file, 2, { fault: "request-replaced" })).code, "request-not-regular");
});

test("machine CLI reports a fault before the command starts", async () => {
    const result = await run(["machine", "plan", "--request", "-"], { fault: "signal-handlers" });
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

test("an unwritable explicit parent is refused before a workspace is opened", {
    skip: process.platform === "win32" || process.getuid?.() === 0
}, async (context) => {
    const { folder, file } = requestFile(context);
    const output = path.join(folder, "denied");
    const state = path.join(folder, "state");
    const source = path.join(folder, "input.png");
    fs.mkdirSync(output, { mode: 0o555 });
    fs.writeFileSync(source, require("../../integration/lib/png-fixtures.cjs").pngFixtures().still);
    assert.throws(() => fs.writeFileSync(path.join(output, "negative-control"), ""), { code: "EACCES" });
    const options = { env: { HOME: state, XDG_STATE_HOME: state } };
    for (const kind of ["file", "directory"]) {
        const destination = { kind, path: kind === "file" ? path.join(output, "target.pdf") : output };
        fs.writeFileSync(file, JSON.stringify({ schemaVersion: 3, contract: "image-files-to-pdf/request/page-layout", destination, inputs: [source] }));
        const plan = await run(["machine", "plan", "--request", file], options);
        assert.equal(plan.status, 1, plan.stdout + plan.stderr);
        assert.equal(JSON.parse(plan.stdout).issues[0].code, "destination-denied");
        const conversion = await run(["machine", "convert", "--request", file], options);
        assert.equal(conversion.status, 1, conversion.stdout + conversion.stderr);
        const receipt = JSON.parse(conversion.stdout);
        assert.deepEqual(receipt.documents, []);
        assert.equal(receipt.issues[0].code, "destination-denied");
        assert.ok(!fs.existsSync(state));
        assert.deepEqual(fs.readdirSync(output), []);
    }
});

test("a one-time reporting failure retains plan and selection evidence in a versioned receipt", async (context) => {
    const { folder, file } = requestFile(context);
    const input = path.join(folder, "input");
    fs.mkdirSync(input);
    const visible = path.join(input, "visible.png");
    fs.writeFileSync(visible, require("../../integration/lib/png-fixtures.cjs").pngFixtures().still);
    fs.writeFileSync(path.join(input, ".hidden.png"), "This must never be opened.");
    const output = path.join(folder, "advisory.pdf");
    fs.writeFileSync(file, JSON.stringify({ schemaVersion: 3, contract: "image-files-to-pdf/request/page-layout", inputs: [input, visible], destination: { kind: "file", path: output } }));
    const result = await run(["machine", "plan", "--request", file], { fault: "receipt-serialization-fails" });
    assert.equal(result.status, 1, result.stdout + result.stderr);
    assert.equal(result.stderr, "");
    const receipt = parseReceipt(result.stdout);
    assert.equal(receipt.schemaVersion, 4);
    assert.equal(receipt.toolVersion, VERSION);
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

test("an unexpected command teardown failure is carried in the machine receipt", async (context) => {
    const { file } = requestFile(context, "{}");
    const result = await run(["machine", "plan", "--request", file], { fault: "command-close-fails" });
    assert.equal(result.status, 1);
    assert.equal(result.stderr, "");
    const receipt = parseReceipt(result.stdout);
    assert.equal(receipt.state, "invalid-request");
    assert.ok(receipt.issues.some((issue) => /command teardown failed/u.test(issue.message)));
});

test("a TIFF with corrupt pixel data reports damage and its intact sibling converts", async (context) => {
    const { folder, file } = requestFile(context);
    const intact = path.join(folder, "intact.tiff");
    const damaged = path.join(folder, "damaged.tiff");
    fs.writeFileSync(intact, deflateTiff(deflateSync(Buffer.alloc(16 * 16))));
    fs.writeFileSync(damaged, deflateTiff(Buffer.from("broken strip data")));
    fs.writeFileSync(file, JSON.stringify({
        schemaVersion: 3, contract: "image-files-to-pdf/request/page-layout", inputs: [damaged, intact],
        destination: { kind: "beside-sources", mode: "separate" }
    }));
    const options = { entry: process.env.IFTP_TEST_CLI ?? CLI, timeout: 60000,
        env: { HOME: folder, USERPROFILE: folder, LOCALAPPDATA: folder, XDG_STATE_HOME: folder } };
    const plan = await run(["machine", "plan", "--request", file], options);
    assert.equal(plan.status, 0, plan.stdout + plan.stderr);
    assert.equal(parseReceipt(plan.stdout).plan.documents.length, 2);

    const result = await run(["machine", "convert", "--request", file], options);
    assert.equal(result.status, 1, result.stdout + result.stderr);
    const [failure, success] = parseReceipt(result.stdout).documents;
    assert.equal(failure.state, "failed");
    assert.deepEqual(failure.issues.map(({ code, stage }) => [code, stage]), [["damaged", "preparation"]]);
    assert.equal(success.state, "saved");
    execFileSync("qpdf", ["--check", success.output], { stdio: "pipe" });
    assert.equal(fs.existsSync(path.join(folder, "damaged.pdf")), false);
});

test("neutral mattes embed one grayscale channel at the source depth and colored mattes embed RGB", async (context) => {
    const { grayAlphaPng } = require("../../integration/lib/png-fixtures.cjs");
    const { folder } = requestFile(context);
    const env = { HOME: folder, USERPROFILE: folder, LOCALAPPDATA: folder, XDG_STATE_HOME: folder };
    for (const depth of [8, 16]) {
        const source = path.join(folder, `gray-${depth}.png`);
        fs.writeFileSync(source, grayAlphaPng(depth));
        for (const [matte, space] of [["FFFFFF", "/DeviceGray"], ["808080", "/DeviceGray"], ["4080C0", "/DeviceRGB"]]) {
            const target = path.join(folder, `gray-${depth}-${matte}.pdf`);
            const response = await run(["convert", "--output", target, "--background", matte, source], { env, timeout: 60000 });
            assert.equal(response.status, 0, response.stderr + response.stdout);
            const { qpdf } = JSON.parse(execFileSync("qpdf", ["--json", "--json-key=qpdf", target], { encoding: "utf8" }));
            const raster = Object.values(qpdf[1]).map((object) => object.stream?.dict).filter((entry) => entry?.["/Subtype"] === "/Image");
            assert.deepEqual(raster.map((entry) => [entry["/ColorSpace"], entry["/BitsPerComponent"]]), [[space, depth]], matte);
        }
    }
});
