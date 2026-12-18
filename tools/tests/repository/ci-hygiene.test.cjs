"use strict";

const assert = require("node:assert/strict");
const { spawnSync } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const { parse } = require("yaml");

const root = path.resolve(__dirname, "../../..");
const read = (file) => parse(fs.readFileSync(path.join(root, file), "utf8"));
const attemptSuffix = `-attempt-\${{ github.run_attempt }}`;

function scratch(context) {
    const folder = fs.mkdtempSync(path.join(os.tmpdir(), "iftp-ci-hygiene-"));
    context.after(() => fs.rmSync(folder, { recursive: true, force: true }));
    return folder;
}

test("the workflow gate rejects both implicit and explicit dependency caches", async () => {
    const { checkWorkflows } = await import("../../lint/workflow-rules.mjs");
    const setupNode = "actions/setup-node@8fccf151e3ba8038c300f83b40c8fd1e94f9c5ce";
    const check = (action, inputs = "") => checkWorkflows({ available: false, files: ["ci.yml"],
        read: () => `jobs:\n  quality:\n    runs-on: ubuntu-24.04\n    steps:\n      - uses: ${action}\n${inputs}` });
    const disabled = "        with:\n          package-manager-cache: false\n";
    await assert.rejects(() => check(setupNode), /must disable the Actions dependency cache/u);
    await assert.rejects(() => check(setupNode, `${disabled}          cache: npm\n`), /must disable the Actions dependency cache/u);
    await assert.rejects(
        () => check("actions/cache/restore@8fccf151e3ba8038c300f83b40c8fd1e94f9c5ce"),
        /must disable the Actions dependency cache/u
    );
    assert.match(await check(setupNode, disabled), /1 workflows/u);
});

test("hosted qualification artifacts keep attempt-scoped uploads and bound downloads", () => {
    const workflows = fs.readdirSync(path.join(root, ".github/workflows")).filter((file) => file.endsWith(".yml"));
    const steps = workflows.flatMap((file) =>
        Object.values(read(`.github/workflows/${file}`).jobs).flatMap((job) => job.steps ?? []));
    for (const action of ["source-quality", "native-coverage-gate"]) {
        steps.push(...read(`.github/actions/${action}/action.yml`).runs.steps);
    }
    const uploads = steps.filter((step) => step.uses?.startsWith("actions/upload-artifact@"));
    const downloads = steps.filter((step) => step.uses?.startsWith("actions/download-artifact@"));
    assert.ok(uploads.length && downloads.length, "exercise both producers and consumers");
    for (const { with: input } of uploads) {
        assert.ok(input.name.endsWith(attemptSuffix), input.name);
        assert.equal(input.overwrite, undefined);
    }
    for (const { with: input } of downloads) {
        if (input["artifact-ids"] === undefined) {
            assert.ok((input.name ?? input.pattern).endsWith(attemptSuffix), input.name ?? input.pattern);
        } else {
            assert.match(input["artifact-ids"], /^\$\{\{ (?:needs\.(?:build|package)\.outputs\.artifact-id|inputs\.candidate-artifact-id) \}\}$/u);
        }
        for (const selector of ["github-token", "run-id", "repository"]) { assert.equal(input[selector], undefined, selector); }
    }
    const linux = read(".github/workflows/native-cli.yml").jobs.linux.steps;
    assert.ok(linux.some((step) => /docker build --no-cache -t iftp-native /u.test(step.run)));
});

function assertArtifactHandoffs(release, native) {
    const sourceId = `\${{ needs.build.outputs.artifact-id }}`;
    const jobId = `\${{ steps.upload.outputs.artifact-id }}`;
    const download = (job, folder) => job.steps.filter((step) =>
        step.uses?.startsWith("actions/download-artifact@") && step.with?.path === folder);
    const assertDownload = (job, folder, artifactId) => {
        const [step, ...duplicates] = download(job, folder);
        assert.ok(step && !duplicates.length, "each consumer must select one artifact");
        assert.deepEqual(step.with, { "artifact-ids": artifactId, path: folder }, "download must use the producer's artifact ID");
    };
    const assertProducer = (job, name) => {
        assert.equal(job.outputs["artifact-id"], jobId);
        assert.ok(job.steps.some((step) => step.id === "upload" &&
            step.uses?.startsWith("actions/upload-artifact@") && step.with.name === name));
    };
    assertProducer(release.jobs.build, `release-dist${attemptSuffix}`);
    assertProducer(native.jobs.package, `npm-package${attemptSuffix}`);
    assert.equal(release.jobs["native-cli"].with["candidate-artifact-id"], sourceId);
    assert.equal(native.on.workflow_call.inputs["candidate-artifact-id"].type, "string");
    for (const name of ["qualify", "native-coverage-gate", "publish", "npm"]) {
        assertDownload(release.jobs[name], "release", sourceId);
    }
    for (const name of ["linux", "windows", "windows-x64"]) {
        const job = native.jobs[name];
        assert.ok(job.needs.includes("package"), "each consumer depends on the package producer");
        assertDownload(job, "release", `\${{ inputs.candidate-artifact-id }}`);
        assertDownload(job, "npm-package", `\${{ needs.package.outputs.artifact-id }}`);
    }
}

test("release and npm test consumers keep the producer's immutable ID on retry", () => {
    const release = read(".github/workflows/release.yml");
    const native = read(".github/workflows/native-cli.yml");
    assertArtifactHandoffs(release, native);
    const candidate = native.jobs.linux.steps.find((step) => step.with?.path === "release");
    candidate.with = { name: `release-dist${attemptSuffix}`, path: "release" };
    assert.throws(() => assertArtifactHandoffs(release, native), /download must use the producer's artifact ID/u);
    candidate.with = { "artifact-ids": `\${{ inputs.candidate-artifact-id }}`, path: "release" };
    const packageDownload = native.jobs["windows-x64"].steps.find((step) => step.with?.path === "npm-package");
    packageDownload.with = { name: `npm-package${attemptSuffix}`, path: "npm-package" };
    assert.throws(() => assertArtifactHandoffs(release, native), /download must use the producer's artifact ID/u);
});

test("attempt downloads are staged under canonical names only after all inputs qualify", (context) => {
    const work = scratch(context);
    const incoming = path.join(work, "incoming");
    const staged = path.join(work, "staged");
    fs.mkdirSync(incoming);
    const current = "native-coverage-linux-attempt-4";
    const previous = "native-coverage-linux-x64-attempt-3";
    fs.mkdirSync(path.join(incoming, current));
    fs.writeFileSync(path.join(incoming, current, "coverage.json"), '{"producer":"linux"}');
    fs.mkdirSync(path.join(incoming, previous));
    const stage = (attempt) => spawnSync(process.execPath,
        [path.join(root, "tools/attempt-artifacts.mjs"), "native-coverage", incoming, staged],
        { cwd: root, encoding: "utf8", env: { ...process.env, GITHUB_RUN_ATTEMPT: attempt } });
    const stale = stage("4");
    assert.equal(stale.status, 1, stale.stderr);
    assert.match(stale.stderr, /only native-coverage directories from attempt 4/u);
    assert.equal(fs.existsSync(staged), false);
    assert.equal(fs.existsSync(path.join(incoming, current, "coverage.json")), true);
    const missingAttempt = stage("");
    assert.equal(missingAttempt.status, 1, missingAttempt.stderr);
    assert.match(missingAttempt.stderr, /a GitHub run attempt/u);
    fs.rmdirSync(path.join(incoming, previous));
    const currentAttempt = stage("4");
    assert.equal(currentAttempt.status, 0, currentAttempt.stderr);
    assert.deepEqual(fs.readdirSync(staged), ["native-coverage-linux"]);
    assert.equal(fs.readFileSync(path.join(staged, "native-coverage-linux", "coverage.json"), "utf8"), '{"producer":"linux"}');
    assert.deepEqual(fs.readdirSync(incoming), []);
});

function posixRestoreFixture(context) {
    const work = scratch(context);
    const bin = path.join(work, "bin");
    const runner = path.join(work, "runner temporary");
    const prior = path.join(work, "prior");
    const runnerPath = path.join(work, "runner-path");
    for (const directory of [bin, runner, prior]) { fs.mkdirSync(directory); }
    fs.writeFileSync(path.join(prior, "preexisting"), "unchanged");
    const { packageManager } = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8"));
    const fakeNpm = `#!/bin/bash
set -eu
case "$npm_config_cache" in "$RUNNER_TEMP"/iftp-npm.*) ;; *) exit 88 ;; esac
case "$1" in
  install)
    test "$#" -eq 6
    test "$1 $2 $3 $4" = "install --global --ignore-scripts --prefix"
    test "$5/cache" = "$npm_config_cache"
    test "$6" = "$EXPECTED_NPM_PIN"
    test -z "$(ls -A "$npm_config_cache")"
    mkdir "$5/bin"
    cp "$0" "$5/bin/npm"
    touch "$npm_config_cache/installed"
    echo installed
    ;;
  --version)
    test "$0" = "\${npm_config_cache%/cache}/bin/npm"
    test -f "$npm_config_cache/installed"
    echo "$ACTIVE_NPM_VERSION"
    ;;
  ci)
    test "$0" = "\${npm_config_cache%/cache}/bin/npm"
    test "$*" = "ci --ignore-scripts"
    test -f "$npm_config_cache/installed"
    echo restored
    ;;
  *) exit 89 ;;
esac
`;
    fs.writeFileSync(path.join(bin, "npm"), fakeNpm, { mode: 0o755 });
    const action = read(".github/actions/qa-dependencies/action.yml");
    const { steps } = action.runs;
    const { run: command } = steps.find((step) => step.shell === "bash");
    const cacheVariable = "npm_config_cache";
    const restore = (version, lockfile = action.inputs["restore-lockfile"].default) =>
        spawnSync("bash", ["--noprofile", "--norc", "-eo", "pipefail", "-c", command], {
        cwd: root, encoding: "utf8", env: { ...process.env, RUNNER_TEMP: runner, GITHUB_PATH: runnerPath, [cacheVariable]: prior,
            RESTORE_LOCKFILE: lockfile, EXPECTED_NPM_PIN: packageManager, ACTIVE_NPM_VERSION: version,
            PATH: `${bin}${path.delimiter}${process.env.PATH}` }
        });
    return { restore, packageManager, runner, runnerPath, prior };
}

test("the POSIX hosted restore starts with an empty private cache, requires the pin and cleans both outcomes", {
    skip: process.platform === "win32"
}, (context) => {
    const { restore, packageManager, runner, runnerPath, prior } = posixRestoreFixture(context);
    const good = restore(packageManager.slice("npm@".length));
    assert.ifError(good.error);
    assert.equal(good.status, 0, good.stderr);
    assert.match(good.stdout, /^installed\nrestored\n$/u);
    const [installed] = fs.readdirSync(runner);
    assert.deepEqual(fs.readdirSync(runner), [installed]);
    const installedBin = path.join(runner, installed, "bin");
    assert.equal(fs.readFileSync(runnerPath, "utf8").trim(), installedBin);
    assert.deepEqual(fs.readdirSync(path.join(runner, installed)), ["bin"]);
    const wrong = restore("0.0.0");
    assert.ifError(wrong.error);
    assert.equal(wrong.status, 1, wrong.stderr);
    assert.match(wrong.stdout, /^installed\n$/u);
    assert.deepEqual(fs.readdirSync(runner), [installed]);
    assert.equal(fs.readFileSync(runnerPath, "utf8").trim(), installedBin);
    assert.equal(fs.readFileSync(path.join(prior, "preexisting"), "utf8"), "unchanged");
});

test("the POSIX install-only mode provides the pinned npm without restoring the checkout", {
    skip: process.platform === "win32"
}, (context) => {
    const { restore, packageManager, runner, runnerPath } = posixRestoreFixture(context);
    const rejected = restore(packageManager.slice("npm@".length), "yes");
    assert.equal(rejected.status, 2, rejected.stderr);
    assert.match(rejected.stderr, /restore-lockfile must be true or false/u);
    assert.deepEqual(fs.readdirSync(runner), []);
    const installed = restore(packageManager.slice("npm@".length), "false");
    assert.equal(installed.status, 0, installed.stderr);
    assert.match(installed.stdout, /^installed\n$/u);
    const bin = fs.readFileSync(runnerPath, "utf8").trim();
    assert.deepEqual(fs.readdirSync(path.dirname(bin)), ["bin"]);
    assert.equal(fs.existsSync(path.join(bin, "npm")), true);
});
