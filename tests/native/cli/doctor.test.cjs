"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { spawnSync, execFileSync } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");
const Ajv = require("ajv/dist/2020");
const { area, cli } = require("../../integration/lib/pdf-fixtures.cjs");
const { interruptBeforePublication } = require("../../integration/lib/interrupted-pdf.cjs");
const { fixture } = require("../../integration/lib/workspace-fixture.cjs");

test("Windows doctor distinguishes a helper startup failure from missing scratch", { skip: process.platform !== "win32" }, (context) => {
    const { root, run, witness } = fixture(context);
    const operation = "doctor";
    const schema = run(["schema", "doctor"], { operation: "machine" });
    const validate = new Ajv().compile(JSON.parse(schema.stdout));
    const args = ["--plan", "--destination", root];
    const hook = path.resolve(__dirname, "../faults/windows-helper-not-started.cjs").replaceAll("\\", "/");
    const failing = { TEMP: root, TMP: root, NODE_OPTIONS: `${process.env.NODE_OPTIONS ?? ""} --require="${hook}"` };
    const failed = run(["--json", ...args], { operation, variables: failing });
    const absent = path.join(root, "missing");
    // Keep compiler scratch available without letting the helper create Node's probe scratch directory.
    const scratch = run(["--json", ...args], { operation, variables: { TEMP: absent, TMP: root } });
    assert.equal(fs.existsSync(absent), false);
    for (const result of [failed, scratch]) {
        assert.equal(result.status, 1, result.stderr + result.stdout);
        assert.equal(result.stderr, "");
        assert.ok(validate(JSON.parse(result.stdout)), JSON.stringify(validate.errors));
        assert.ok(!result.stdout.includes("witness"));
        assert.ok(!result.stdout.includes("Injected helper startup"));
    }
    const checksOf = (result) => Object.fromEntries(JSON.parse(result.stdout).checks.map(({ id, status }) => [id, status]));
    assert.deepEqual(checksOf(failed), {
        node: "passed", destination: "passed", "windows-platform": "failed", "probe-scratch": "unconfirmed", vipsheader: "unconfirmed"
    });
    assert.deepEqual(checksOf(scratch), { node: "passed", destination: "passed", "probe-scratch": "failed", vipsheader: "unconfirmed" });
    const paths = run(["--json", "--show-paths", ...args], { operation, variables: failing });
    assert.equal(JSON.parse(paths.stdout).checks.find(({ id }) => id === "destination").path, root);
    assert.ok(!paths.stdout.includes("witness"));
    const human = run(args, { operation, variables: failing });
    assert.match(human.stdout, /windows-platform: failed.*PowerShell helper/u);
    assert.ok(!human.stdout.includes(witness));
});

test("doctor shares setup evidence, redacts paths and leaves abandoned work untouched", { skip: process.platform === "win32" }, (context) => {
    const root = fs.realpathSync(area(context));
    const env = { ...process.env, HOME: root, XDG_STATE_HOME: path.join(root, "state") };
    const run = (args, options = {}) => spawnSync(process.execPath, [cli, ...args], {
        encoding: "utf8", cwd: root, timeout: 30000, ...options, env: { ...env, ...options.env }
    });
    const source = path.join(root, "source.png");
    execFileSync("vips", ["black", source, "32", "24", "--bands", "3"]);
    const intended = path.join(root, "abandoned.pdf");
    const staged = interruptBeforePublication(run, source, intended, env);
    const bytes = fs.readFileSync(staged);
    const script = path.join(root, "version-only");
    fs.writeFileSync(script, '#!/bin/sh\nif [ "$1" = "--version" ]; then echo vips-8.19.0; exit 0; fi\nexit 7\n', { mode: 0o700 });
    const validate = new Ajv().compile(JSON.parse(run(["machine", "schema", "doctor"]).stdout));
    for (const [flags, overrides, status] of [[["--plan"], { IMAGE_FILES_TO_PDF_VIPS: script }, 0], [[], { IMAGE_FILES_TO_PDF_VIPS: script }, 1]]) {
        const result = run(["doctor", "--json", ...flags], { env: overrides });
        assert.equal(result.status, status, result.stdout + result.stderr);
        const report = JSON.parse(result.stdout);
        assert.ok(validate(report), JSON.stringify(validate.errors));
        assert.ok(!result.stdout.includes(root));
        const vips = report.checks.find(({ id }) => id === "vips");
        assert.equal(vips?.status, status === 0 ? undefined : "failed");
        assert.deepEqual(fs.readFileSync(staged), bytes);
        assert.ok(!fs.existsSync(intended));
    }
    const detailed = run(["doctor", "--json", "--plan", "--show-paths", "--destination", root]);
    assert.equal(JSON.parse(detailed.stdout).checks.find(({ id }) => id === "destination").path, root);
});
