"use strict";

const assert = require("node:assert/strict");
const { spawnSync } = require("node:child_process");
const { readFile } = require("node:fs/promises");
const path = require("node:path");
const test = require("node:test");
const { parse, stringify } = require("yaml");

const root = path.resolve(__dirname, "../../..");
const gateAction = "./.github/actions/native-coverage-gate";
const read = async (file) => parse(await readFile(path.join(root, file), "utf8"));

function checkRelease(release, mergeAction) {
    const { publish, qualify, "native-coverage": producers, "native-coverage-gate": gate } = release.jobs;
    assert.ok(publish.needs.includes("native-coverage-gate"), "publication needs the merged gate");
    assert.equal(publish.if, undefined, "publication uses the normal success condition");
    for (const need of ["build", "qualify", "native-coverage"]) { assert.ok(gate.needs.includes(need), `gate needs ${need}`); }
    assert.equal(gate.if, undefined, "the gate requires successful producer jobs");
    assert.equal(producers.uses, "./.github/workflows/native-cli.yml");
    assert.equal(producers.with.coverage, true);
    assert.ok(qualify.steps.some((step) => /native-coverage\.mjs collect macos-coverage/u.test(step.run)));
    assert.ok(qualify.steps.some((step) => step.with?.name === `native-coverage-macos-coverage-attempt-\${{ github.run_attempt }}`));
    assert.match(gate.env.CANDIDATE_DIGEST, /^\$\{\{ needs\.build\.outputs\.digest \}\}$/u);
    const verify = gate.steps.findIndex((step) => /release-candidate\.mjs verify release/u.test(step.run));
    const merge = gate.steps.findIndex((step) => step.uses === gateAction);
    assert.ok(verify >= 0 && verify < merge, "the gate checks candidate bytes before the merge");
    for (const bundle of ["Image-Files-to-PDF.cjs", "Image-Files-to-PDF.jxa"]) {
        assert.ok(gate.steps[verify].run.includes(`cmp dist/${bundle} release/${bundle}`), bundle);
    }
    const checks = mergeAction.runs.steps;
    assert.ok(checks.some((step) => step.with?.pattern === `native-coverage-*-attempt-\${{ github.run_attempt }}`));
    assert.ok(checks.some((step) => /native-coverage\.mjs gate/u.test(step.run)));
    assert.ok([...gate.steps, ...checks].every((step) => !step.if && !step["continue-on-error"]),
        "all merge steps are required");
}

test("publishing waits for the tagged candidate coverage matrix to pass", async () => {
    const [release, action] = await Promise.all([
        read(".github/workflows/release.yml"), read(".github/actions/native-coverage-gate/action.yml")
    ]);
    checkRelease(release, action);
    const missing = parse(stringify(release));
    missing.jobs.publish.needs = ["build", "qualify", "native-cli"];
    assert.throws(() => checkRelease(missing, action), /publication needs the merged gate/u);
    const artifactOnly = parse(stringify(release));
    artifactOnly.jobs["native-coverage"].with.coverage = false;
    assert.throws(() => checkRelease(artifactOnly, action));
    const bypass = parse(stringify(release));
    bypass.jobs["native-coverage-gate"].steps.at(-1)["continue-on-error"] = true;
    assert.throws(() => checkRelease(bypass, action), /all merge steps are required/u);
});

function verifyMacosCoverageGuard(script) {
    if (process.platform === "win32") { return; }
    const valid = { MACOS_RESULT: "success", COVERAGE_ARTIFACT_ID: "123" };
    for (const [changes, diagnostic] of [
        [{}, ""],
        [{ MACOS_RESULT: "abandoned", COVERAGE_ARTIFACT_ID: "" }, "producer state: abandoned"],
        [{ MACOS_RESULT: "cancelled" }, "producer state: cancelled"],
        [{ COVERAGE_ARTIFACT_ID: "" }, "did not report an artifact ID"]
    ]) {
        const run = spawnSync("bash", ["-e", "-c", script], { env: { ...process.env, ...valid, ...changes } });
        assert.ifError(run.error);
        assert.equal(run.status, diagnostic ? 1 : 0);
        if (diagnostic) {
            assert.ok(run.stderr.toString().includes(diagnostic), run.stderr.toString());
            assert.match(run.stderr.toString(), /QA\.md/u);
        } else { assert.equal(run.stderr.toString(), ""); }
    }
}

test("Quality requires coverage from one macOS runner and verifies retained evidence before merging", async () => {
    const { jobs } = await read(".github/workflows/quality.yml");
    const { "macos-integration": mac, "macos-coverage": receipt, "native-coverage-gate": gate } = jobs;
    assert.deepEqual(Object.entries(jobs).filter(([, job]) => job["runs-on"] === "macos-26").map(([name]) => name),
        ["macos-integration"]);
    assert.equal(mac.strategy, undefined);
    const integration = mac.steps.findIndex((step) => step.run === "npm run test:integration:macos");
    const coverage = mac.steps.findIndex((step) => /native-coverage\.mjs collect macos-coverage/u.test(step.run));
    const upload = mac.steps.findIndex((step) => step.with?.name === `native-coverage-macos-coverage-attempt-\${{ github.run_attempt }}`);
    assert.ok(integration >= 0 && integration < coverage && coverage < upload);
    assert.equal(mac.steps[upload].with["if-no-files-found"], "error");
    assert.ok([integration, coverage, upload].every((index) => !mac.steps[index].if && !mac.steps[index]["continue-on-error"]));
    assert.equal(receipt.needs, "macos-integration");
    assert.equal(receipt.if, "always()");
    assert.ok(gate.needs.includes("macos-coverage"));
    const merge = gate.steps.find((step) => step.run?.includes("tools/quality-coverage-artifacts.mjs"));
    assert.match(merge.run, /quality-coverage-artifacts\.mjs[^\n]*\n[^\n]*native-coverage\.mjs gate/u);
    assert.ok(!merge.if && !merge["continue-on-error"]);
    const [check] = receipt.steps;
    assert.deepEqual(check.env, {
        MACOS_RESULT: `\${{ needs.macos-integration.result }}`,
        COVERAGE_ARTIFACT_ID: `\${{ needs.macos-integration.outputs.coverage-artifact-id }}`
    });
    verifyMacosCoverageGuard(check.run);
});

function checkStagingToolchain({ steps }) {
    const setup = steps.findIndex((step) => step.uses === "./.github/actions/qa-dependencies");
    const stage = steps.findIndex((step) => /npm stage publish/u.test(step.run));
    assert.ok(setup >= 0 && setup < stage, "staging must use the exact npm bootstrap");
    assert.equal(steps[setup].with?.["restore-lockfile"], "false", "staging must leave the checkout dependencies uninstalled");
    assert.ok(steps.every((step) => !/npm (?:install|ci)\b/u.test(step.run)), "staging must not restore dependencies directly");
}

test("npm staging uses the pinned install-only toolchain", async () => {
    const { npm } = (await read(".github/workflows/release.yml")).jobs;
    checkStagingToolchain(npm);
    const restore = parse(stringify(npm));
    restore.steps.find((step) => step.uses === "./.github/actions/qa-dependencies").with["restore-lockfile"] = "true";
    assert.throws(() => checkStagingToolchain(restore), /checkout dependencies uninstalled/u);
    const ambient = parse(stringify(npm));
    const index = ambient.steps.findIndex((step) => step.uses === "./.github/actions/qa-dependencies");
    ambient.steps[index] = { run: "npm install --global npm@12.2.3" };
    assert.throws(() => checkStagingToolchain(ambient), /exact npm bootstrap/u);
});
