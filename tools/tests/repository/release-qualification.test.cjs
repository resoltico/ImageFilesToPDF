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

function checkReleaseMacCoverage(qualify) {
    assert.equal(qualify.name, "Qualify the release candidate on macOS");
    const macCoverage = qualify.steps.findIndex((step) => /native-coverage\.mjs collect macos-coverage/u.test(step.run));
    const macUpload = qualify.steps.findIndex((step) => step.with?.name === `native-coverage-macos-coverage-attempt-\${{ github.run_attempt }}`);
    assert.ok(macCoverage >= 0 && macCoverage < macUpload, "macOS uploads after collecting coverage");
    assert.equal(qualify.steps[macUpload].name, "Upload native coverage record");
    assert.equal(qualify.steps[macUpload].with["if-no-files-found"], "error");
    assert.ok([macCoverage, macUpload].every((index) => !qualify.steps[index].if && !qualify.steps[index]["continue-on-error"]),
        "macOS coverage and upload are required");
}

function checkReleaseCoverageMerge(gate, mergeAction) {
    assert.deepEqual(gate.permissions, { contents: "read", actions: "read" });
    assert.match(gate.env.CANDIDATE_DIGEST, /^\$\{\{ needs\.build\.outputs\.digest \}\}$/u);
    const verify = gate.steps.findIndex((step) => /release-candidate\.mjs verify release/u.test(step.run));
    const merge = gate.steps.findIndex((step) => step.uses === gateAction);
    assert.ok(verify >= 0 && verify < merge, "the gate checks candidate bytes before the merge");
    for (const bundle of ["Image-Files-to-PDF.cjs", "Image-Files-to-PDF.jxa"]) {
        assert.ok(gate.steps[verify].run.includes(`cmp dist/${bundle} release/${bundle}`), bundle);
    }
    const checks = mergeAction.runs.steps;
    const stage = checks.findIndex((step) => step.run === 'node tools/native-coverage-artifacts.mjs release "$RUNNER_TEMP/native-coverage"');
    const mergeCoverage = checks.findIndex((step) => step.run === 'node tools/native-coverage.mjs gate "$RUNNER_TEMP/native-coverage"');
    assert.ok(stage >= 0 && stage < mergeCoverage, "merge uses the staged Release producer records");
    assert.equal(gate.env.GH_TOKEN, undefined);
    assert.deepEqual([...gate.steps, ...checks].filter((step) => step.env?.GH_TOKEN !== undefined), [checks[stage]],
        "only the staging step receives the Actions token");
    assert.equal(checks[stage].env.GH_TOKEN, `\${{ github.token }}`);
    assert.ok([...gate.steps, ...checks].every((step) => !step.if && !step["continue-on-error"]),
        "all merge steps are required");
}

function checkRelease(release, mergeAction) {
    const { build, quality, publish, qualify, "native-coverage": producers, "native-coverage-gate": gate } = release.jobs;
    assert.equal(build.needs, "quality");
    assert.equal(quality.needs, "mutation");
    assert.ok(quality.steps.some((step) => step.env?.MUTATION_ATTEMPT === `\${{ needs.mutation.outputs.verified-attempt }}` &&
        step.run?.includes('test "$MUTATION_ATTEMPT" = "$GITHUB_RUN_ATTEMPT"')), "source quality requires the current mutation campaign");
    assert.deepEqual(publish.needs, ["build", "qualify", "native-cli", "native-coverage-gate"],
        "publication needs the candidate, artifact tests and merged coverage");
    assert.equal(publish.if, undefined, "publication uses the normal success condition");
    for (const need of ["build", "qualify", "native-coverage"]) { assert.ok(gate.needs.includes(need), `gate needs ${need}`); }
    assert.equal(gate.if, undefined, "the gate requires successful producer jobs");
    assert.equal(producers.uses, "./.github/workflows/native-cli.yml");
    assert.equal(producers.with.coverage, true);
    checkReleaseMacCoverage(qualify);
    checkReleaseCoverageMerge(gate, mergeAction);
}

test("publishing waits for the release candidate coverage matrix to pass", async () => {
    const [release, action] = await Promise.all([
        read(".github/workflows/release.yml"), read(".github/actions/native-coverage-gate/action.yml")
    ]);
    checkRelease(release, action);
    const missing = parse(stringify(release));
    missing.jobs.publish.needs = ["build", "qualify", "native-cli"];
    assert.throws(() => checkRelease(missing, action), /publication needs the candidate, artifact tests and merged coverage/u);
    const artifactOnly = parse(stringify(release));
    artifactOnly.jobs["native-coverage"].with.coverage = false;
    assert.throws(() => checkRelease(artifactOnly, action));
    const bypass = parse(stringify(release));
    bypass.jobs["native-coverage-gate"].steps.at(-1)["continue-on-error"] = true;
    assert.throws(() => checkRelease(bypass, action), /all merge steps are required/u);
    const wrongWorkflow = parse(stringify(action));
    const staging = wrongWorkflow.runs.steps.find((step) => step.env?.GH_TOKEN);
    staging.run = staging.run.replace(" release ", " quality ");
    assert.throws(() => checkRelease(release, wrongWorkflow), /merge uses the staged Release producer records/u);
    const mixedMutation = parse(stringify(release));
    const mutationGuard = mixedMutation.jobs.quality.steps.find((step) => step.env?.MUTATION_ATTEMPT);
    mutationGuard.run = mutationGuard.run.replace('test "$MUTATION_ATTEMPT" = "$GITHUB_RUN_ATTEMPT"', "");
    assert.throws(() => checkRelease(mixedMutation, action), /source quality requires the current mutation campaign/u);
});

function verifyMacosCoverageGuard(script) {
    if (process.platform === "win32") { return; }
    const valid = { MACOS_RESULT: "success", COVERAGE_ARTIFACT_ID: "123" };
    for (const [changes, diagnostic] of [
        [{}, ""],
        [{ MACOS_RESULT: "abandoned", COVERAGE_ARTIFACT_ID: "" }, "producer state: abandoned"],
        [{ MACOS_RESULT: "cancelled" }, "producer state: cancelled"],
        [{ MACOS_RESULT: "skipped", COVERAGE_ARTIFACT_ID: "" }, "producer state: skipped"],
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

function checkQualityMacStages(mac) {
    assert.equal(mac.needs, "source-quality");
    assert.equal(mac.if, undefined, "macOS integration must wait for successful source quality.");
    const lookup = mac.steps.findIndex((step) => /macos-artifact-evidence\.mjs prepare/u.test(step.run));
    const integration = mac.steps.findIndex((step) => /npm run test:integration:macos/u.test(step.run));
    const checkpoint = mac.steps.findIndex((step) => step.with?.name === `macos-artifact-checkpoint-attempt-\${{ github.run_attempt }}`);
    const coverage = mac.steps.findIndex((step) => /native-coverage\.mjs collect macos-coverage/u.test(step.run));
    const upload = mac.steps.findIndex((step) => step.with?.name === `native-coverage-macos-coverage-attempt-\${{ github.run_attempt }}`);
    assert.ok(lookup >= 0 && lookup < integration && integration < checkpoint && checkpoint < coverage && coverage < upload);
    assert.equal(mac.steps[lookup].id, "artifact-checkpoint");
    assert.equal(mac.steps[lookup].env.GH_TOKEN, `\${{ github.token }}`);
    assert.match(mac.steps[integration].run, /test:integration:macos\n\s*node tools\/macos-artifact-evidence\.mjs record/u);
    for (const index of [integration, checkpoint]) {
        assert.equal(mac.steps[index].if, "steps.artifact-checkpoint.outputs.reuse != 'true'");
    }
    assert.equal(mac.steps[checkpoint].name, "Upload macOS artifact checkpoint");
    assert.equal(mac.steps[checkpoint]["continue-on-error"], true);
    assert.equal(mac.steps[upload].name, "Upload native coverage record");
    assert.equal(mac.steps[upload].with["if-no-files-found"], "error");
    assert.ok([coverage, upload].every((index) => !mac.steps[index].if));
    assert.ok([lookup, integration, coverage, upload].every((index) => !mac.steps[index]["continue-on-error"]));
}

test("Quality requires coverage from one macOS runner and verifies retained evidence before merging", async () => {
    const { jobs } = await read(".github/workflows/quality.yml");
    const { "macos-integration": mac, "macos-coverage": receipt, "native-coverage-gate": gate } = jobs;
    assert.deepEqual(Object.entries(jobs).filter(([, job]) => job["runs-on"] === "macos-26").map(([name]) => name),
        ["macos-integration"]);
    assert.equal(mac.strategy, undefined);
    checkQualityMacStages(mac);
    assert.throws(() => checkQualityMacStages({ ...mac, needs: undefined }));
    assert.throws(() => checkQualityMacStages({ ...mac, if: "always()" }), /must wait for successful source quality/u);
    const bypass = { ...mac, steps: mac.steps.map((step) =>
        step.name === "Qualify native coverage on macOS" ? { ...step, if: "false" } : step) };
    assert.throws(() => checkQualityMacStages(bypass));
    assert.equal(receipt.needs, "macos-integration");
    assert.equal(receipt.if, "always()");
    assert.ok(gate.needs.includes("macos-coverage"));
    assert.equal(gate.if, `\${{ !cancelled() }}`);
    assert.match(gate.steps[0].run, /test "\$MACOS_RESULT" = success\n\s*test "\$NATIVE_RESULT" = success/u);
    const merge = gate.steps.find((step) => step.run?.includes("tools/native-coverage-artifacts.mjs"));
    assert.match(merge.run, /native-coverage-artifacts\.mjs quality [^\n]*\n[^\n]*native-coverage\.mjs gate/u);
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
