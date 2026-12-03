"use strict";

/*
 * The workflow gate as a whole: which files it reads, whether it consults
 * actionlint, and that it can be shown to fail rather than only observed
 * passing against a repository that is already correct.
 */

const assert = require("node:assert/strict");
const test = require("node:test");

const load = () => import("../../../tools/lint/workflow-rules.mjs");

const PINNED = "actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1";

const steps = (action) => `jobs:\n  sample:\n    runs-on: ubuntu-24.04\n    steps:\n      - uses: ${action}\n`;

test("the gate reads the workflows it was given", async () => {
    // Driven against fixtures, so it can be shown to fail rather than only
    // observed passing against a repository that is already correct.
    const { checkWorkflows } = await load();

    await assert.rejects(
        () => checkWorkflows({
            available: false,
            files: ["bad.yml"],
            read: () => Promise.resolve(steps("actions/checkout@v4"))
        }),
        /must be pinned to a commit SHA/u
    );

    assert.match(
        await checkWorkflows({
            available: false,
            files: ["good.yml"],
            read: () => Promise.resolve(steps(PINNED))
        }),
        /1 workflows/u
    );
});

test("whether actionlint runs is decided by asking, not by an option", async () => {
    // `options.available ?? hasActionlint()` becoming `&&` would leave
    // actionlint permanently skipped in production, where no option is
    // passed — and the gate would still report success.
    const { checkWorkflows } = await load();
    const asked = [];
    const result = await checkWorkflows({
        files: ["good.yml"],
        read: () => Promise.resolve(steps(PINNED)),
        probe: () => {
            asked.push("probed");

            throw new Error("shellcheck-style absence");
        }
    });

    assert.deepEqual(asked, ["probed"], "the probe must be consulted");
    assert.match(result, /actionlint not installed, skipped/u);
});

test("an explicit availability still overrides the probe", async () => {
    const { checkWorkflows } = await load();

    assert.match(
        await checkWorkflows({
            available: false,
            files: ["good.yml"],
            read: () => Promise.resolve(steps(PINNED)),
            probe: () => {
                throw new Error("must not be consulted");
            }
        }),
        /not installed, skipped/u
    );
});

test("job-level reusable workflows and step actions are both checked", async () => {
    const { checkWorkflows } = await load();
    const read = (uses) => () => Promise.resolve(`jobs:\n  called:\n    "uses": "${uses}"\n${steps(PINNED).split("\n").slice(1).join("\n")}`);
    const options = { available: false, files: ["reusable.yml"] };
    await assert.rejects(() => checkWorkflows({ ...options, read: read("example/ci/.github/workflows/check.yml@main") }),
        /reusable\.yml: actions must be pinned .*@main/u);
    assert.match(await checkWorkflows({ ...options, read: read("./.github/workflows/native-cli.yml") }), /1 workflows/u);
});

test("only workflow step and job keys count as action references", async () => {
    const { checkWorkflows } = await load();
    const text = `jobs:
  sample:
    runs-on: ubuntu-24.04
    env:
      uses: actions/checkout@v4
    steps:
      # uses: actions/checkout@v4
      - run: |
          echo 'uses: actions/checkout@v4'
`;
    assert.match(await checkWorkflows({ available: false, files: ["quoted.yml"], read: () => text }), /1 workflows/u);
});

test("literal runner labels are checked and matrix expressions stay with the matrix producer", async () => {
    const { checkWorkflows } = await load();
    const options = { available: false, files: ["runner.yml"] };
    const read = (runner) => () => `jobs:\n  sample:\n    runs-on: ${runner}\n`;
    for (const runner of ["ubuntu-latest", '["self-hosted", "windows-latest"]',
        '{ group: native, labels: ["macos-latest"] }']) {
        await assert.rejects(() => checkWorkflows({ ...options, read: read(runner) }),
            /runner images must be named, not floating: .*?-latest/u);
    }
    for (const runner of ['"ubuntu-24.04"', '["ubuntu-24.04"]', `\${{ matrix.runner }}`]) {
        assert.match(await checkWorkflows({ ...options, read: read(runner) }), /1 workflows/u);
    }
});

test("duplicate workflow keys fail with the filename", async () => {
    const { checkWorkflows } = await load();
    await assert.rejects(() => checkWorkflows({ available: false, files: ["ambiguous.yml"],
        read: () => "jobs: {}\n'jobs': {}\n" }), /ambiguous\.yml: invalid workflow YAML/u);
});
