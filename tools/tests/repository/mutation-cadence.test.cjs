"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const yaml = require("yaml");

const root = path.join(__dirname, "../../..");
const workflow = (name) => yaml.parse(fs.readFileSync(path.join(root, `.github/workflows/${name}.yml`), "utf8"));
const action = () => yaml.parse(fs.readFileSync(path.join(root, ".github/actions/source-quality/action.yml"), "utf8"));

function requireWeeklyMutation({ mutation, quality }) {
    assert.ok(Object.hasOwn(mutation.on, "workflow_call"));
    assert.ok(Object.hasOwn(mutation.on, "workflow_dispatch"));
    assert.equal(mutation.on.schedule?.length, 1);
    const fields = mutation.on.schedule[0].cron.split(/\s+/u);
    assert.equal(fields.length, 5);
    assert.equal(fields[2], "*");
    assert.equal(fields[3], "*");
    assert.match(fields[4], /^[0-6]$/u);
    assert.notEqual(fields[4], quality.on.schedule[0].cron.split(/\s+/u)[4]);
    assert.deepEqual(mutation.jobs.shard.strategy.matrix.shard, [1, 2, 3, 4]);
    const { shard, verify } = mutation.jobs;
    assert.equal(verify.needs, "shard");
    assert.equal(verify.if, "always()");
    for (const job of [shard, verify]) {
        assert.deepEqual(job.steps.filter(({ uses }) => uses?.startsWith("./")).map(({ uses }) => uses),
            ["./.github/actions/qa-dependencies"]);
    }
    assert.ok(shard.steps.some(({ run }) => run?.includes("tools/mutation-shards.mjs run")));
    assert.ok(verify.steps.some(({ with: inputs }) => /mutation-shard-\*-attempt-\$\{\{ github\.run_attempt \}\}/u.test(inputs?.pattern ?? "")));
    const verifyReport = verify.steps.find(({ id }) => id === "evidence");
    assert.deepEqual(verifyReport?.run.trim().split("\n").map((line) => line.trim()), [
        'node tools/attempt-artifacts.mjs mutation-shard "$RUNNER_TEMP/mutation-shard-downloads" "$RUNNER_TEMP/mutation-shards"',
        'node tools/mutation-shards.mjs verify "$RUNNER_TEMP/mutation-shards"',
        'test "$SHARD_RESULT" = success',
        'echo "attempt=$GITHUB_RUN_ATTEMPT" >> "$GITHUB_OUTPUT"'
    ]);
    assert.match(verifyReport.env.SHARD_RESULT, /^\$\{\{ needs\.shard\.result \}\}$/u);
    assert.equal(verify.steps.filter(({ run }) => run?.includes("$SHARD_RESULT")).length, 1);
    const upload = verify.steps.find(({ with: inputs }) => /mutation-report-attempt-\$\{\{ github\.run_attempt \}\}/u.test(inputs?.name ?? ""));
    assert.match(upload?.if, /!cancelled\(\).+hashFiles\('reports\/mutation\/report\.json'\).+hashFiles\('reports\/mutation\/evidence\.json'\)/u);
}

function requireFastQuality({ quality, sourceAction, packageScripts }) {
    assert.equal(quality.jobs.mutation, undefined);
    assert.ok(quality.jobs["source-quality"]);
    assert.equal(quality.jobs["source-quality"].needs, undefined);
    assert.equal(packageScripts.quality, "npm run quality:source");
    assert.ok(sourceAction.runs.steps.some(({ run }) => run === "npm run quality:source"));
    assert.ok(sourceAction.runs.steps.some(({ uses }) => uses === "./.github/actions/source-analyzers"));
}

function requireReleaseMutation({ release }) {
    assert.equal(release.jobs.mutation.uses, "./.github/workflows/mutation.yml");
    assert.equal(release.jobs.quality.needs, "mutation");
    assert.ok(release.jobs.quality.steps.some(({ run }) => run?.includes('test "$MUTATION_RESULT" = success')));
}

function requireCadence(candidate) {
    requireWeeklyMutation(candidate);
    requireFastQuality(candidate);
    requireReleaseMutation(candidate);
}

test("weekly mutation owns its report while PR quality stays source-only and release tags still mutate", () => {
    const current = { mutation: workflow("mutation"), quality: workflow("quality"), release: workflow("release"),
        sourceAction: action(), packageScripts: JSON.parse(fs.readFileSync(path.join(root, "package.json"))).scripts };
    requireCadence(current);
    for (const change of [
        (copy) => { delete copy.mutation.on.schedule; },
        (copy) => { copy.mutation.on.schedule[0].cron = copy.quality.on.schedule[0].cron; },
        (copy) => { delete copy.mutation.on.workflow_dispatch; },
        (copy) => { delete copy.mutation.jobs.verify; },
        (copy) => { copy.mutation.jobs.verify.needs = undefined; },
        (copy) => { copy.mutation.jobs.verify.steps.push({ uses: "./.github/actions/source-analyzers" }); },
        (copy) => { copy.mutation.jobs.shard.steps.push({ uses: "./.github/actions/source-quality" }); },
        (copy) => { copy.mutation.jobs.verify.steps = copy.mutation.jobs.verify.steps.filter(({ run }) =>
            !run?.includes("tools/mutation-shards.mjs verify")); },
        (copy) => { copy.mutation.jobs.verify.steps.unshift({ run: 'test "$SHARD_RESULT" = success' }); },
        (copy) => { delete copy.mutation.jobs.verify.steps.find(({ with: inputs }) => inputs?.name?.startsWith("mutation-report-")).if; },
        (copy) => {
            const step = copy.mutation.jobs.verify.steps.find(({ id }) => id === "evidence");
            step.run = step.run.replace('test "$SHARD_RESULT" = success\n', "");
        },
        (copy) => { copy.quality.jobs.mutation = { uses: "./.github/workflows/mutation.yml" }; },
        (copy) => { copy.packageScripts.quality = "npm run quality:source && npm run test:mutation"; },
        (copy) => { copy.sourceAction.runs.steps = copy.sourceAction.runs.steps.filter(({ uses }) =>
            uses !== "./.github/actions/source-analyzers"); },
        (copy) => { delete copy.release.jobs.mutation; }
    ]) {
        const copy = globalThis.structuredClone(current);
        change(copy);
        assert.throws(() => requireCadence(copy));
    }
});
