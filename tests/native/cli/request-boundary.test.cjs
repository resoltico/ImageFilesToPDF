"use strict";

const assert = require("node:assert/strict");
const { spawnSync } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const { pathToFileURL } = require("node:url");
const { pngFixtures } = require("../../integration/lib/png-fixtures.cjs");

const artifact = path.resolve(__dirname, "../../../dist/Image-Files-to-PDF.cjs");

function fixture(context) {
    const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "iftp-request-boundary-"));
    context.after(() => fs.rmSync(cwd, { recursive: true, force: true }));
    fs.writeFileSync(path.join(cwd, "source.png"), pngFixtures().single);
    const run = (args, input) => {
        const result = spawnSync(process.execPath, [artifact, ...args], { cwd, encoding: "utf8", input, timeout: 20000 });
        assert.ifError(result.error);
        return result;
    };
    return { cwd, run };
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
    const base = { schemaVersion: 1, inputs: ["source.png"], destination: { kind: "file", path: "planned.pdf" } };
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

test("the CLI refuses nonlocal request and settings URLs in their respective transports", (context) => {
    const { run } = fixture(context);
    const url = "https://example.invalid/configuration.json";
    machineRefusal(run(["machine", "plan", "--request", url]), "request-path", "request");
    const human = run(["plan", "--output", "planned.pdf", "--settings", url, "source.png"]);
    assert.equal(human.status, 2, human.stderr + human.stdout);
    assert.equal(human.stdout, "");
    assert.equal(human.stderr, "The JSON file must use a local path or file URL.\n");
});

test("human plans preserve settings from a local file URL and apply typed flags", (context) => {
    const { cwd, run } = fixture(context);
    const settings = path.join(cwd, "page settings.json");
    fs.writeFileSync(settings, JSON.stringify({ quality: 64, imageMetadata: "preserve" }));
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
    assert.match(invalid.stderr, /`quality` must be a JSON number/u);
    assert.deepEqual(fs.readdirSync(cwd).sort(), ["page settings.json", "source.png"]);
});

test("a malformed human invocation directs the user to usage", (context) => {
    const { run } = fixture(context);
    for (const [command, stdout] of [["convert", "No PDF was created.\n"], ["plan", ""]]) {
        const result = run([command, "--output", "planned.pdf", "--bad-option", "source.png"]);
        assert.equal(result.status, 2, result.stderr + result.stdout);
        assert.equal(result.stdout, stdout);
        assert.match(result.stderr, /Unknown option --bad-option\./u);
        assert.match(result.stderr, /Run image-files-to-pdf --help for usage\./u);
    }
});
