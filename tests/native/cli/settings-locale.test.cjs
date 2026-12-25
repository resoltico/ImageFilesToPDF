"use strict";

const assert = require("node:assert/strict");
const { spawnSync } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const { pngFixtures } = require("../../integration/lib/png-fixtures.cjs");

const CLI = path.resolve(process.env.IFTP_TEST_CLI ?? path.resolve(__dirname, "../../../dist/Image-Files-to-PDF.cjs"));
const TIMEOUT = 30000;
const DEFAULT_LOCALE = path.join(__dirname, "../faults/presentation-locale.cjs");

function cli(locale, args, input) {
    const env = { ...process.env, LANG: locale, LC_ALL: locale };
    const preload = process.platform === "win32" ? ["--require", DEFAULT_LOCALE] : [];
    env.IFTP_TEST_PRESENTATION_LOCALE = locale.split(".")[0].replaceAll("_", "-");
    const run = spawnSync(process.execPath, [...preload, CLI, ...args], { env, encoding: "utf8", input, timeout: TIMEOUT });
    assert.ifError(run.error);
    assert.equal(run.signal, null);
    return run;
}

test("human CLI errors use the presentation locale and machine diagnostics stay invariant", () => {
    const flags = ["plan", "--beside-sources", "--resolution-limit", "1018", "dummy.png"];
    const texts = ["en_ZA.UTF-8", "fr_FR.UTF-8"].map((locale) => cli(locale, flags));
    assert.deepEqual(texts.map(({ status }) => status), [2, 2]);
    assert.match(texts[0].stderr, /72 to 1\u00a0017\./u);
    assert.match(texts[1].stderr, /72 to 1,017\./u);
    const input = JSON.stringify({ schemaVersion: 3, contract: "image-files-to-pdf/request/page-layout", inputs: ["dummy.png"], destination: { kind: "beside-sources", mode: "combined" }, settings: { resolutionLimit: 1018 } });
    const flagsJson = ["machine", "plan", "--request", "-"];
    const first = cli("en_ZA.UTF-8", flagsJson, input);
    const second = cli("fr_FR.UTF-8", flagsJson, input);
    assert.equal(first.status, 2);
    assert.equal(first.stdout, second.stdout);
    const [issue] = JSON.parse(first.stdout).issues;
    assert.equal(issue.params.maximum, 1017);
    assert.match(issue.message, /72 to 1,017\./u);
    assert.equal(Object.hasOwn(issue, "messageId"), false);
});

test("effective numeric settings follow the presentation locale while machine settings stay numeric", () => {
    using scratch = fs.mkdtempDisposableSync(path.join(os.tmpdir(), "iftp-settings-locale-"));
    const root = fs.realpathSync(scratch.path);
    const source = path.join(root, "sample.png");
    fs.writeFileSync(source, pngFixtures().still);
    const receipts = [];
    for (const [locale, resolution] of [["en_US.UTF-8", "1,017"], ["en_ZA.UTF-8", "1\u00a0017"], ["fr_FR.UTF-8", "1,017"]]) {
        const help = cli(locale, ["--help"]);
        assert.equal(help.status, 0, help.stderr);
        assert.ok(help.stdout.includes("--resolution-limit 72–1017 (default 300)"));
        assert.match(help.stdout, /--margin-percent 0\|5 \(default 0\)/u);
        assert.match(help.stdout, /Enter numeric options without grouping separators/u);
        const plan = cli(locale, ["plan", "--beside-sources", "--margin-percent", "5", "--resolution-limit", "1017", source]);
        assert.equal(plan.status, 0, plan.stderr);
        assert.ok(plan.stdout.includes(`  Maximum resolution — ${resolution} ppi\n`), plan.stdout);
        assert.ok(plan.stdout.includes("  JPEG quality — 82 (JPEG re-encoding only)\n"));
        assert.match(plan.stdout, /Minimum margin — 5%/u);
        const request = path.join(root, "request.json");
        fs.writeFileSync(request, JSON.stringify({ schemaVersion: 3, contract: "image-files-to-pdf/request/page-layout", inputs: [source],
            destination: { kind: "beside-sources", mode: "combined" }, settings: { resolutionLimit: 1017 } }));
        const machine = cli(locale, ["machine", "plan", "--request", request]);
        assert.equal(machine.status, 0, machine.stderr);
        const effective = JSON.parse(machine.stdout).plan.settings;
        assert.deepEqual([effective.resolutionLimit, effective.marginPercent], [1017, "0"]);
        receipts.push(machine.stdout);
    }
    assert.deepEqual(receipts, [receipts[0], receipts[0], receipts[0]]);
    assert.deepEqual(fs.readdirSync(root).sort(), ["request.json", "sample.png"]);
});

test("a margin flag overrides a settings file after validating both layers", () => {
    using scratch = fs.mkdtempDisposableSync(path.join(os.tmpdir(), "iftp-invalid-margin-"));
    const settings = path.join(scratch.path, "settings.json");
    const source = path.join(scratch.path, "sample.png");
    fs.writeFileSync(source, pngFixtures().still);
    const args = ["plan", "--beside-sources", "--settings", settings, "--margin-percent", "5", source];
    fs.writeFileSync(settings, '{"schemaVersion":1,"settings":{"marginPercent":"0"}}');
    const plan = cli("en_US.UTF-8", args);
    assert.equal(plan.status, 0, plan.stderr);
    assert.match(plan.stdout, /Minimum margin — 5%/u);
    fs.writeFileSync(settings, '{"schemaVersion":1,"settings":{"marginPercent":"5%"}}');
    const invalid = cli("en_US.UTF-8", args);
    assert.equal(invalid.status, 2);
    assert.match(invalid.stderr, /marginPercent/u);
});
