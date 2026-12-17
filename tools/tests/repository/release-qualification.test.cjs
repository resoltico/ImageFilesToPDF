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
    const [release, quality, action] = await Promise.all([
        read(".github/workflows/release.yml"), read(".github/workflows/quality.yml"), read(".github/actions/native-coverage-gate/action.yml")
    ]);
    checkRelease(release, action);
    assert.ok(quality.jobs["native-coverage-gate"].steps.some((step) => step.uses === gateAction));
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

test("Quality uses one macOS runner and rejects missing or stale macOS coverage", async () => {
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
    const [check] = receipt.steps;
    assert.deepEqual(check.env, {
        MACOS_RESULT: `\${{ needs.macos-integration.result }}`,
        COVERAGE_ATTEMPT: `\${{ needs.macos-integration.outputs.coverage-attempt }}`,
        COVERAGE_ARTIFACT_ID: `\${{ needs.macos-integration.outputs.coverage-artifact-id }}`
    });
    if (process.platform === "win32") { return; }
    const valid = { MACOS_RESULT: "success", COVERAGE_ATTEMPT: "2", GITHUB_RUN_ATTEMPT: "2", COVERAGE_ARTIFACT_ID: "123" };
    for (const [changes, status] of [[{}, 0], [{ MACOS_RESULT: "cancelled" }, 1],
        [{ COVERAGE_ATTEMPT: "1" }, 1], [{ COVERAGE_ARTIFACT_ID: "" }, 1]]) {
        const run = spawnSync("bash", ["-e", "-c", check.run], { env: { ...process.env, ...valid, ...changes } });
        assert.ifError(run.error);
        assert.equal(run.status, status);
    }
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
