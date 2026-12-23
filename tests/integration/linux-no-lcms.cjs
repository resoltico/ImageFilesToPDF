"use strict";

const assert = require("node:assert/strict");
const { spawnSync } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const { pngFixtures } = require("./lib/png-fixtures.cjs");
const { parseReceipt } = require("./lib/receipt.cjs");

const artifact = path.resolve(process.env.IFTP_TEST_CLI ?? "dist/Image-Files-to-PDF.cjs");
const vips = "/usr/local/bin/vips";
const missingOperation = 'VipsOperation: class "icc_transform" not found';

function run(file, args, options) {
    const result = spawnSync(file, args, { encoding: "utf8", timeout: 20000, ...options });
    assert.ifError(result.error);
    return result;
}

function assertNativeBuild() {
    const version = run(vips, ["--version"]);
    assert.equal(version.status, 0, version.stderr);
    assert.equal(version.stdout.trim(), "vips-8.19.0");
    const operation = run(vips, ["-l", "icc_transform"]);
    assert.equal(operation.status, 1, operation.stderr);
    assert.match(operation.stderr, /'icc_transform' is not the name of a vips class/u);
}

function verifyConversionRefusals(cli, request) {
    const human = cli(["convert", "--output", "result.pdf", "source.png"]);
    assert.equal(human.status, 3, human.stderr + human.stdout);
    assert.equal(human.stdout, "");
    assert.ok(human.stderr.includes(vips));
    assert.match(human.stderr, /ICC color management is unavailable.*liblcms2-dev.*-Dlcms=enabled/u);
    assert.ok(!human.stderr.includes(missingOperation));
    const machine = cli(["machine", "convert", "--request", "-"], request);
    assert.equal(machine.status, 3, machine.stderr + machine.stdout);
    assert.equal(machine.stderr, "");
    const receipt = parseReceipt(machine.stdout);
    assert.equal(receipt.state, "setup-failed");
    assert.deepEqual(receipt.documents, []);
    assert.deepEqual(receipt.rejected, []);
    assert.equal(receipt.issues.length, 1);
    const [issue] = receipt.issues;
    assert.equal(issue.code, "tool-unusable");
    assert.equal(issue.stage, "setup");
    assert.deepEqual(issue.params, { name: "vips", cause: "failed", capability: "icc-color-management",
        variable: "IMAGE_FILES_TO_PDF_VIPS", value: vips });
    assert.match(issue.message, /ICC color management is unavailable/u);
    assert.equal(issue.diagnostic.path, vips);
    assert.equal(issue.diagnostic.status, 1);
    assert.ok(issue.diagnostic.message.split("\n").includes(missingOperation), issue.diagnostic.message);
}

test("the pinned LCMS-disabled installation plans but refuses both conversion transports at setup", () => {
    assertNativeBuild();
    using scratch = fs.mkdtempDisposableSync(path.join(os.tmpdir(), "iftp-no-lcms-"));
    const cwd = scratch.path;
    const env = { ...process.env, IMAGE_FILES_TO_PDF_VIPS: vips, TMPDIR: cwd, XDG_STATE_HOME: path.join(cwd, "state") };
    fs.writeFileSync(path.join(cwd, "source.png"), pngFixtures().still);
    const request = JSON.stringify({ schemaVersion: 3, contract: "image-files-to-pdf/request/destination",
        inputs: ["source.png"], destination: { kind: "file", path: "result.pdf" } });
    const cli = (args, input) => run(process.execPath, [artifact, ...args], { cwd, env, input });
    const plan = cli(["machine", "plan", "--request", "-"], request);
    assert.equal(plan.status, 0, plan.stderr + plan.stdout);
    assert.equal(plan.stderr, "");
    assert.equal(parseReceipt(plan.stdout).plan.documents.length, 1);
    verifyConversionRefusals(cli, request);
    assert.deepEqual(fs.readdirSync(cwd), ["source.png"]);
});
