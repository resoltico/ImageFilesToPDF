"use strict";

const assert = require("node:assert/strict");
const { execFileSync, spawnSync } = require("node:child_process");
const { parseReceipt } = require("../../integration/lib/receipt.cjs");
const { shellLiteral } = require("../../integration/lib/shell-literal.cjs");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const { pathToFileURL } = require("node:url");
const { pngFixtures, pngWithHeaderFields, pngWithExtraChunk } = require("../../integration/lib/png-fixtures.cjs");

const artifact = path.resolve(process.env.IFTP_TEST_CLI ?? path.resolve(__dirname, "../../../dist/Image-Files-to-PDF.cjs"));

function fixture(context) {
    const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "iftp-request-boundary-"));
    context.after(() => fs.rmSync(cwd, { recursive: true, force: true }));
    fs.writeFileSync(path.join(cwd, "source.png"), pngFixtures().still);
    const run = (args, input, overrides) => {
        const result = spawnSync(process.execPath, [artifact, ...args], {
            cwd, encoding: "utf8", input, env: { ...process.env, ...overrides }, timeout: 20000
        });
        assert.ifError(result.error);
        return result;
    };
    return { cwd, run };
}

function versionOnlyHeader(cwd) {
    const witness = path.join(cwd, "header-calls");
    const temp = process.platform === "win32" ? "TEMP" : "TMPDIR";
    const env = { [temp]: cwd, XDG_STATE_HOME: path.join(cwd, "state") };
    if (process.platform === "win32") {
        const hook = path.resolve(__dirname, "../faults/version-only-header.cjs").replaceAll("\\", "/");
        return {
            env: { ...env, NODE_OPTIONS: `${process.env.NODE_OPTIONS ?? ""} --require="${hook}"`,
                IFTP_TEST_WITNESS: witness },
            witness, params: { name: "vipsheader", cause: "failed" }, files: ["header-calls", "source.png"]
        };
    }
    const tool = path.join(cwd, "header é");
    fs.writeFileSync(tool, `#!/bin/sh
if [ "$1" = --version ]; then echo vips-8.19.0; exit 0; fi
echo "$3" >> header-calls
echo 'header read unavailable' >&2
exit 1
`, { mode: 0o700 });
    return { env: { ...env, IMAGE_FILES_TO_PDF_VIPSHEADER: tool }, witness,
        params: { name: "vipsheader", cause: "failed", variable: "IMAGE_FILES_TO_PDF_VIPSHEADER", value: tool },
        files: ["header é", "header-calls", "source.png"] };
}

test("a version-only header reader fails setup before the CLI inspects a selected source", (context) => {
    const { cwd, run } = fixture(context);
    const { env, witness, params, files } = versionOnlyHeader(cwd);
    const request = { schemaVersion: 3, contract: "image-files-to-pdf/request/page-layout", inputs: ["missing.png"],
        destination: { kind: "file", path: "planned.pdf" } };
    const result = run(["machine", "plan", "--request", "-"], JSON.stringify(request), env);
    assert.equal(result.status, 3, result.stderr + result.stdout);
    assert.equal(result.stderr, "");
    const receipt = parseReceipt(result.stdout);
    assert.equal(receipt.state, "setup-failed");
    assert.equal(receipt.plan, null);
    assert.deepEqual(receipt.rejected, []);
    const [issue] = receipt.issues;
    assert.equal(receipt.issues.length, 1);
    assert.equal(issue.code, "tool-unusable");
    assert.equal(issue.stage, "setup");
    assert.deepEqual(issue.params, params);
    const calls = fs.readFileSync(witness, "utf8").trimEnd().split("\n");
    assert.equal(calls.length, 1);
    assert.match(calls[0].replaceAll("\\", "/"), /iftp-check-[^/]+\/test é\.png$/u);
    assert.deepEqual(fs.readdirSync(cwd).sort(), files);
});

test("a working header reader plans without vips and reports an unavailable setup temp directory", (context) => {
    const { cwd, run } = fixture(context);
    const variable = process.platform === "win32" ? "TEMP" : "TMPDIR";
    const env = { IMAGE_FILES_TO_PDF_VIPS: path.join(cwd, "absent-vips.exe") };
    const args = ["plan", "--output", "planned.pdf", "source.png"];
    const valid = run(args, undefined, { ...env, [variable]: cwd });
    assert.equal(valid.status, 0, valid.stderr + valid.stdout);
    const separate = run(["plan", "--output-dir", cwd, "source.png"], undefined, { ...env, [variable]: cwd });
    assert.equal(separate.status, 0, separate.stderr + separate.stdout);
    const missing = path.join(cwd, "no-temp");
    const invalid = run(args, undefined, { ...env, [variable]: missing });
    assert.equal(invalid.status, 3, invalid.stderr + invalid.stdout);
    assert.equal(invalid.stdout, "");
    assert.match(invalid.stderr, new RegExp(variable, "u"));
    assert.ok(invalid.stderr.includes(missing), invalid.stderr);
    assert.deepEqual(fs.readdirSync(cwd), ["source.png"]);
});

for (const [label, bytes] of [
    ["an invalid IHDR compression method", pngWithHeaderFields([8, 2, 1, 0, 0])],
    ["an indexed PNG without a palette", pngWithHeaderFields([8, 3, 0, 0, 0], { includePalette: false })],
    ["an unknown critical chunk", pngWithExtraChunk("ABCD")]
]) {
    test(`the CLI refuses ${label} in a thumbnail before creating a PDF`, { skip: process.platform === "win32" }, (context) => {
        const { cwd, run } = fixture(context);
        const wrapper = path.join(cwd, "thumbnail-probe");
        const sample = path.join(cwd, "thumbnail.png");
        const temporary = path.join(cwd, "temporary");
        const state = path.join(cwd, "state");
        const vips = execFileSync("/usr/bin/which", ["vips"], { encoding: "utf8" }).trim();
        fs.mkdirSync(temporary);
        fs.writeFileSync(wrapper, `#!/bin/sh
case "$1:$2" in
    thumbnail:*/iftp-check-*/*) exec cp ${shellLiteral(sample)} "$3" ;;
    *) exec ${shellLiteral(vips)} "$@" ;;
esac
`, { mode: 0o700 });
        const env = { IMAGE_FILES_TO_PDF_VIPS: wrapper, TMPDIR: temporary, XDG_STATE_HOME: state };
        const request = JSON.stringify({ schemaVersion: 3, contract: "image-files-to-pdf/request/page-layout", inputs: ["source.png"],
            destination: { kind: "file", path: "result.pdf" } });
        fs.writeFileSync(sample, bytes);
        const result = run(["machine", "convert", "--request", "-"], request, env);
        assert.equal(result.status, 3, result.stderr + result.stdout);
        assert.equal(result.stderr, "");
        const receipt = parseReceipt(result.stdout);
        assert.equal(receipt.state, "setup-failed");
        assert.deepEqual(receipt.documents, []);
        assert.deepEqual(receipt.issues.map(({ code, params, diagnostic }) => [code, params.cause, diagnostic.status]),
            [["tool-unusable", "unrecognized-output", 0]]);
        assert.deepEqual(fs.readdirSync(temporary), []);
        assert.equal(fs.existsSync(path.join(cwd, "result.pdf")), false);
        assert.equal(fs.existsSync(state), false);
    });
}

function machineRefusal(result, code, field) {
    assert.equal(result.status, 2, result.stderr + result.stdout);
    assert.equal(result.stderr, "");
    const receipt = JSON.parse(result.stdout);
    assert.equal(receipt.operation, "plan");
    assert.equal(receipt.state, "invalid-request");
    assert.equal(receipt.plan, null);
    assert.deepEqual(receipt.issues.map((issue) => [issue.code, issue.stage, issue.field]), [[code, "request", field]]);
}

test("machine plan refuses mistyped fields before opening a plan", (context) => {
    const { run } = fixture(context);
    const base = { schemaVersion: 3, contract: "image-files-to-pdf/request/page-layout", inputs: ["source.png"], destination: { kind: "file", path: "planned.pdf" } };
    const args = ["machine", "plan", "--request", "-"];
    const valid = run(args, JSON.stringify(base));
    assert.equal(valid.status, 0, valid.stderr + valid.stdout);
    assert.equal(JSON.parse(valid.stdout).plan.documents.length, 1);
    const invalid = [
        [{ inputs: "source.png" }, "request-inputs", "inputs"],
        [{ inputs: [] }, "request-inputs", "inputs"],
        [{ inputs: ["source.png", ""] }, "request-inputs", "inputs"],
        [{ inputs: ["source.png", 5] }, "request-inputs", "inputs"],
        [{ order: "given-order" }, "request-order", "order"],
        [{ recursive: "false" }, "request-type", "recursive"],
        [{ recursive: false, allowPartial: 0 }, "request-type", "allowPartial"]
    ];
    for (const [override, code, field] of invalid) {
        machineRefusal(run(args, JSON.stringify({ ...base, ...override })), code, field);
    }
});

function destinationBoundary(cwd) {
    const home = path.join(cwd, "home");
    const downloads = path.join(home, "Downloads");
    const scratch = path.join(cwd, "tmp");
    const state = path.join(cwd, "state");
    const out = path.join(cwd, "out");
    for (const folder of [downloads, scratch, out]) { fs.mkdirSync(folder, { recursive: true }); }
    const variables = { HOME: home, XDG_STATE_HOME: state, XDG_CONFIG_HOME: home, LOCALAPPDATA: state, TMPDIR: scratch, TEMP: scratch, TMP: scratch };
    if (process.platform === "win32") {
        const hook = path.resolve(__dirname, "../faults/preload.cjs").replaceAll("\\", "/");
        variables.NODE_OPTIONS = `${process.env.NODE_OPTIONS ?? ""} --require="${hook}"`;
        variables.IFTP_TEST_FAULT = "windows-fixture-downloads";
    }
    return { downloads, scratch, out, variables };
}

function checkDestinationRefusal(result, operation) {
    assert.equal(result.status, 2, result.stderr + result.stdout);
    const receipt = parseReceipt(result.stdout);
    assert.equal(receipt.state, "invalid-request");
    assert.deepEqual(receipt.issues.map(({ code, stage, field }) => [code, stage, field]), [["request-destination", "request", "destination"]]);
    if (operation === "plan") { assert.equal(receipt.plan, null); }
    else { assert.deepEqual([receipt.destination, receipt.settings, receipt.documents], [null, null, []]); }
}

test("machine plan and convert reject array destination kinds before accessing output", (context) => {
    const { cwd, run } = fixture(context);
    const { downloads, scratch, out, variables } = destinationBoundary(cwd);
    const source = path.join(cwd, "source.png");
    const bytes = fs.readFileSync(source);
    const request = { schemaVersion: 3, contract: "image-files-to-pdf/request/page-layout", inputs: ["source.png"] };
    const destinations = [{ kind: "directory", path: out }, { kind: "beside-sources", mode: "combined", timestamp: "20000229_000000" }];
    for (const operation of ["plan", "convert"]) {
        for (const destination of destinations) {
            const result = run(["machine", operation, "--request", "-"],
                JSON.stringify({ ...request, destination: { ...destination, kind: [destination.kind] } }), variables);
            checkDestinationRefusal(result, operation);
        }
    }
    assert.deepEqual(fs.readFileSync(source), bytes);
    assert.deepEqual(fs.readdirSync(cwd).sort(), ["home", "out", "source.png", "tmp"]);
    for (const folder of [downloads, scratch, out]) { assert.deepEqual(fs.readdirSync(folder), []); }
    for (const destination of destinations) {
        const result = run(["machine", "plan", "--request", "-"], JSON.stringify({ ...request, destination }), variables);
        assert.equal(result.status, 0, result.stderr + result.stdout);
        assert.equal(parseReceipt(result.stdout).plan.destination.kind, destination.kind);
    }
});

test("the CLI refuses nonlocal request and settings URLs in their respective transports", (context) => {
    const { run } = fixture(context);
    const url = "https://example.invalid/configuration.json";
    machineRefusal(run(["machine", "plan", "--request", url]), "request-path", "request");
    const human = run(["plan", "--output", "planned.pdf", "--settings", url, "source.png"]);
    assert.equal(human.status, 2, human.stderr + human.stdout);
    assert.equal(human.stdout, "");
    assert.equal(human.stderr, `In settings file ${url}: The JSON file must use a local path or file URL with verifiable directory components.\n`);
});

test("file URL qualifiers are refused before opening a JSON request", (context) => {
    const { cwd, run } = fixture(context);
    const url = pathToFileURL(path.join(cwd, "request.json")).href;
    for (const suffix of ["?query", "#fragment"]) {
        const result = run(["machine", "plan", "--request", url + suffix]);
        machineRefusal(result, "request-path", "request");
        assert.equal(JSON.parse(result.stdout).issues[0].message, "A file URL cannot include a query or a fragment.");
    }
});

test("a missing settings file refuses conversion and names the file", (context) => {
    const { run } = fixture(context);
    const result = run(["convert", "--output", "result.pdf", "--settings", "absent.json", "source.png"]);
    assert.equal(result.status, 2, result.stderr + result.stdout);
    assert.equal(result.stdout, "");
    assert.match(result.stderr, /^The JSON file does not exist: .*absent\.json\.\n$/u);
});

test("an unexpected request path observation error survives as a setup fault", { skip: process.platform === "win32" }, (context) => {
    const { cwd } = fixture(context);
    const folder = `${fs.realpathSync(cwd)}/folder`;
    fs.mkdirSync(folder);
    fs.writeFileSync(path.join(cwd, "request.json"), "{}");
    const preload = path.join(cwd, "observation-fault.cjs");
    fs.writeFileSync(preload, `
        const fs = require("node:fs");
        const { native } = fs.realpathSync;
        fs.realpathSync.native = (value, ...args) => {
            if (value === ${JSON.stringify(`${folder}/..`)}) { throw new TypeError("injected observation fault"); }
            return native(value, ...args);
        };
    `);
    const result = spawnSync(process.execPath, ["--require", preload, artifact, "machine", "plan", "--request",
        `${folder}/../request.json`], { cwd, encoding: "utf8", timeout: 20000 });
    assert.ifError(result.error);
    assert.equal(result.status, 3, result.stderr + result.stdout);
    assert.equal(result.stderr, "");
    const receipt = JSON.parse(result.stdout);
    assert.equal(receipt.state, "setup-failed");
    assert.equal(receipt.plan, null);
    assert.equal(receipt.issues[0].code, "fault");
    assert.match(receipt.issues[0].message, /injected observation fault/u);
    const human = spawnSync(process.execPath, ["--require", preload, artifact, "plan", "--output", "planned.pdf",
        "--settings", `${folder}/../request.json`, "source.png"], { cwd, encoding: "utf8", timeout: 20000 });
    assert.ifError(human.error);
    assert.equal(human.status, 3, human.stderr);
    assert.equal(human.stdout, "");
    assert.match(human.stderr, /injected observation fault/u);
});

test("human plans preserve settings from a local file URL and apply typed flags", (context) => {
    const { cwd, run } = fixture(context);
    const settings = path.join(cwd, "page settings.json");
    fs.writeFileSync(settings, '{"schemaVersion":1,"settings":{"quality":64,"imageMetadata":"preserve"}}');
    const args = ["plan", "--output", "planned.pdf", "--settings", pathToFileURL(settings).href, "source.png"];
    const valid = run([...args, "--quality", "17", "--paper-size", "Letter"]);
    assert.equal(valid.status, 0, valid.stderr + valid.stdout);
    assert.equal(valid.stderr, "");
    assert.match(valid.stdout, /Image metadata — preserve/u);
    assert.match(valid.stdout, /Paper size — Letter/u);
    assert.match(valid.stdout, /JPEG quality — 17 \(JPEG re-encoding only\)/u);
    const invalid = run([...args, "--quality", "17.5"]);
    assert.equal(invalid.status, 2, invalid.stderr + invalid.stdout);
    assert.equal(invalid.stdout, "");
    assert.match(invalid.stderr, /--quality must be a whole number/u);
    assert.deepEqual(fs.readdirSync(cwd).sort(), ["page settings.json", "source.png"]);
});

test("a malformed human invocation directs the user to usage", (context) => {
    const { run } = fixture(context);
    for (const command of ["convert", "plan"]) {
        const result = run([command, "--output", "planned.pdf", "--bad-option", "source.png"]);
        assert.equal(result.status, 2, result.stderr + result.stdout);
        assert.equal(result.stdout, "");
        assert.match(result.stderr, /Unknown option --bad-option\./u);
        assert.match(result.stderr, /Run image-files-to-pdf --help for usage\./u);
    }
});

test("the human CLI limits mode and timestamp to the corresponding destination", (context) => {
    const { cwd, run } = fixture(context);
    fs.writeFileSync(path.join(cwd, "mode.json"), '{"schemaVersion":1,"settings":{"mode":"combined"}}');
    fs.copyFileSync(path.join(cwd, "source.png"), path.join(cwd, "other.png"));
    const timestamp = "20261205_123456";
    const cases = [
        [["--output", "planned.pdf", "--mode", "combined"], /Choose a PDF mode only when saving beside sources/u],
        [["--output", "planned.pdf", "--settings", "mode.json"], /^In settings file mode\.json: "mode" is not a recognized setting/u],
        [["--output", "planned.pdf", "--timestamp", timestamp], /A timestamp is only available for combined PDFs saved beside the sources/u],
        [["--beside-sources", "--mode", "separate", "--timestamp", timestamp], /A timestamp is only available for combined PDFs saved beside the sources/u],
        [["--beside-sources", "--mode", "unknown"], /Choose combined or separate for the PDF mode/u]
    ];
    for (const [options, wording] of cases) {
        const result = run(["plan", ...options, "source.png"]);
        assert.equal(result.status, 2, result.stderr + result.stdout);
        assert.equal(result.stdout, "");
        assert.match(result.stderr, wording);
    }
    const accepted = run(["plan", "--beside-sources", "--mode", "combined", "--timestamp", timestamp, "source.png", "other.png"]);
    assert.equal(accepted.status, 0, accepted.stderr + accepted.stdout);
    assert.match(accepted.stdout, /Images 2026-12-05 at 12\.34\.56\.pdf/u);
    assert.deepEqual(fs.readdirSync(cwd).sort(), ["mode.json", "other.png", "source.png"]);
});

test("usage refusals name the parsed operation and omit operation-specific fields when unknown", (context) => {
    const { run } = fixture(context);
    for (const tail of [[], ["schema"], ["schema", "other"]]) {
        const response = run(["machine", ...tail]);
        assert.equal(response.status, 2, response.stdout + response.stderr);
        assert.equal(response.stderr, "");
        const receipt = parseReceipt(response.stdout);
        assert.equal(receipt.state, "invalid-request");
        assert.equal(receipt.operation, null);
        assert.equal(Object.hasOwn(receipt, "plan"), false);
        assert.equal(Object.hasOwn(receipt, "documents"), false);
    }
    const plan = run(["machine", "plan"]);
    assert.equal(plan.status, 2);
    assert.equal(parseReceipt(plan.stdout).operation, "plan");
    const convert = run(["machine", "convert"]);
    assert.equal(convert.status, 2);
    assert.equal(parseReceipt(convert.stdout).operation, "convert");
});

test("a strict plan with zero admitted images only suggests correcting the inputs", (context) => {
    const { cwd, run } = fixture(context);
    const result = run(["plan", "--output", path.join(cwd, "report.pdf"), path.join(cwd, "missing.png")]);
    assert.equal(result.status, 1, result.stderr + result.stdout);
    assert.match(result.stderr, /Correct the inputs so at least one image can be included\./u);
    assert.doesNotMatch(result.stderr, /partial conversion/u);
});
