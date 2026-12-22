"use strict";

/*
 * Actions must be pinned to a commit.
 *
 * A tag is a moveable label: whoever owns the action repository can point v4
 * at different code tomorrow, and it would run with whatever permissions the
 * job holds. The repository has pinned by SHA from the start and dependabot
 * keeps the pins current — but nothing checked it, so a single unpinned line
 * would have gone in unnoticed.
 */

const assert = require("node:assert/strict");
const test = require("node:test");

const load = () => import("../../../tools/lint/workflow-rules.mjs");

const PINNED = "actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1";

test("the shared pin policy accepts a full SHA and a local reference", async () => {
    const { assertActionPins } = await load();
    assert.doesNotThrow(() => assertActionPins("quality.yml", [PINNED, "./.github/actions/build"]));
});

test("the shared pin policy refuses tags, branches, bare names and incomplete SHAs", async () => {
    const { assertActionPins } = await load();
    const loose = ["actions/checkout@v4", "actions/checkout@main", "actions/checkout",
        "actions/checkout@v4.1.1", "actions/checkout@3d3c42e", `${PINNED}x`];
    assert.throws(() => assertActionPins("release.yml", loose), (error) => {
        assert.match(error.message, /release\.yml/u);
        assert.ok(error.message.includes(loose.join(", ")));
        return true;
    });
});

test("a workflow is read as text, from where workflows live", async () => {
    // As bytes, every pinning pattern matches nothing and each workflow looks
    // perfectly pinned.
    const { readWorkflow } = await load();
    const calls = [];

    await readWorkflow("quality.yml", (...args) => calls.push(args));
    assert.equal(calls.length, 1);
    assert.equal(calls[0][0], require("node:path").resolve(__dirname, "../../../.github/workflows/quality.yml"));
    assert.equal(calls[0][1], "utf8");
});
