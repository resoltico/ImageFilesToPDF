"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");

const RUN = { id: 784, "head_sha": "a".repeat(40), "run_attempt": 3 };
const MAC = "macos-integration";
const LOOKUP = "Check for a passed macOS artifact suite in this run";
const VERIFY = "Verify the Finder client and CLI on macOS";
const UPLOAD = "Upload macOS artifact checkpoint";
const time = (minute) => `2026-12-22T13:${String(minute).padStart(2, "0")}:00Z`;
const select = () => import("../../macos-checkpoint-selection.mjs").then(({ selectMacosCheckpoint }) => selectMacosCheckpoint);

test("the checkpoint must match the original attempt and the exact artifact inputs", async () => {
    const { checkpointMatches } = await import("../../macos-artifact-evidence.mjs");
    const inputs = {
        version: 1, repository: "owner/project", runId: 100, commit: "c".repeat(40),
        bundles: { "Image-Files-to-PDF.jxa": "a".repeat(64), "Image-Files-to-PDF.cjs": "b".repeat(64) },
        npmTarball: "c".repeat(64), host: { macos: "26.3", node: "v26.15.1", homebrew: "d".repeat(64) }
    };
    const receipt = { ...inputs, attempt: 2 };
    assert.equal(checkpointMatches(receipt, inputs, 2), true);
    for (const change of [{ version: 2 }, { runId: 99 }, { attempt: 3 }, { commit: "a".repeat(40) },
        { bundles: { ...receipt.bundles, "Image-Files-to-PDF.jxa": "b".repeat(64) } }, { npmTarball: "a".repeat(64) },
        { host: { ...receipt.host, homebrew: "a".repeat(64) } }]) {
        assert.equal(checkpointMatches({ ...receipt, ...change }, inputs, 2), false);
    }
});

function step(name, number, [start, end], conclusion = "success") {
    return { name, number, status: "completed", conclusion, "started_at": time(start), "completed_at": time(end) };
}

function job(attempt, changes = {}) {
    const start = (attempt - 1) * 10;
    return {
        name: MAC, id: attempt * 100, "run_id": RUN.id, "head_sha": RUN.head_sha, "run_attempt": attempt,
        "runner_id": 501, status: "completed", conclusion: "failure",
        "created_at": time(start), "started_at": time(start + 1), "completed_at": time(start + 8),
        steps: [
            step(VERIFY, 8, [start + 2, start + 4]),
            step(UPLOAD, 9, [start + 4, start + 5]),
            step("Qualify native coverage on macOS", 10, [start + 5, start + 7], "failure")
        ],
        ...changes
    };
}

function archive(attempt, changes = {}) {
    return {
        id: 800 + attempt, name: `macos-artifact-checkpoint-attempt-${attempt}`, expired: false,
        "size_in_bytes": 300, digest: `sha256:${"d".repeat(64)}`, "created_at": time((attempt - 1) * 10 + 5),
        "workflow_run": { id: RUN.id, "head_sha": RUN.head_sha },
        ...changes
    };
}

test("reuses successful artifact work from a prior failure or cancellation after its upload", async () => {
    const choose = await select();
    const capacity = job(1, { "runner_id": 0, steps: [], conclusion: "cancelled" });
    const current = job(3, { status: "in_progress", steps: [], conclusion: null });
    for (const conclusion of ["failure", "cancelled"]) {
        const prior = job(2, { conclusion });
        prior.steps[2].conclusion = conclusion;
        const evidence = archive(2);
        assert.deepEqual(choose(RUN, [current, prior, capacity], [evidence]), { job: prior, artifact: evidence });
    }
    assert.equal(choose({ ...RUN, "run_attempt": 1 }, [], []), null);
    assert.equal(choose(RUN, [current], []), null);
});

test("ignores a coherent capacity cancellation, an explicitly skipped test, or a carried copy", async () => {
    const choose = await select();
    const prior = job(1);
    const evidence = archive(1);
    const capacity = job(2, { "runner_id": 0, steps: [], conclusion: "cancelled" });
    const skipped = job(2, { steps: [step(LOOKUP, 7, [11, 12]), step(VERIFY, 8, [12, 12], "skipped"),
        step(UPLOAD, 9, [12, 12], "skipped")] });
    const carried = { ...prior, id: 200, "run_attempt": 2, "created_at": time(10) };
    for (const newer of [capacity, skipped, carried]) {
        assert.deepEqual(choose(RUN, [newer, prior], [evidence]), { job: prior, artifact: evidence });
    }
    assert.throws(() => choose(RUN, [prior, carried], [evidence, archive(2)]), /carried/u);
    assert.throws(() => choose(RUN, [carried], [evidence]));
    assert.throws(() => choose(RUN, [prior, { ...carried, "runner_id": 999 }], [evidence]));
    assert.throws(() => choose(RUN, [prior], [evidence]), /history/u);
    assert.throws(() => choose(RUN, [prior, skipped], [evidence, archive(2)]), /contradicts/u);
    skipped.steps[0].conclusion = "skipped";
    assert.equal(choose(RUN, [prior, skipped], [evidence]), null);
});

test("a later incomplete or unsuccessful artifact execution blocks earlier proof", async () => {
    const choose = await select();
    for (const change of [
        (newer) => { newer.status = "in_progress"; },
        (newer) => { newer.steps = []; },
        (newer) => { newer.steps[0].status = "in_progress"; },
        (newer) => { newer.steps[0].conclusion = "failure"; },
        (newer) => { newer.steps[0].conclusion = "cancelled"; },
        (newer) => { newer.steps.splice(1, 1); },
        (newer) => { newer.steps[1].conclusion = "skipped"; },
        (newer) => { newer.steps[1].conclusion = "failure"; },
        (newer) => { newer.steps[1].status = "in_progress"; },
        (newer) => { newer.steps[1].name = "Upload form previews"; }
    ]) {
        const newer = job(2);
        change(newer);
        assert.equal(choose(RUN, [job(1), newer], [archive(1)]), null);
    }
});

test("binds selection to exact job and artifact identity, refusing malformed or expired evidence", async () => {
    const choose = await select();
    const prior = job(2);
    const evidence = archive(2);
    assert.deepEqual(choose(RUN, [job(1), prior], [archive(1), evidence]), { job: prior, artifact: evidence });
    assert.throws(() => choose(RUN, [job(1), prior], [archive(1)]));
    for (const altered of [
        [evidence, { ...evidence, id: 999 }],
        [evidence, archive(4)],
        [evidence, { ...evidence, name: "macos-artifact-checkpoint-attempt-02" }],
        [archive(2, { expired: true })],
        [archive(2, { digest: "unverified" })],
        [archive(2, { "size_in_bytes": 128 * 1024 })],
        [archive(2, { "workflow_run": { id: 999, "head_sha": RUN.head_sha } })],
        [archive(2, { "workflow_run": { id: RUN.id, "head_sha": "b".repeat(40) } })]
    ]) {
        assert.throws(() => choose(RUN, [prior], altered));
    }
    for (const altered of [
        [prior, job(2, { id: 999 })],
        [prior, job(4)],
        [job(2, { "run_id": 999 })],
        [job(2, { "head_sha": "b".repeat(40) })]
    ]) {
        assert.throws(() => choose(RUN, altered, [evidence]));
    }
});

test("requires unique, ordered steps and an artifact created in the upload interval", async () => {
    const choose = await select();
    for (const change of [
        (prior) => { prior.steps.push({ ...prior.steps[0] }); },
        (prior) => { prior.steps.push({ ...prior.steps[1] }); },
        (prior) => { prior.steps[1].number = 7; },
        (prior) => { Object.assign(prior.steps[1], { "started_at": time(13) }); },
        (prior) => { Object.assign(prior.steps[1], { "completed_at": "bad date" }); }
    ]) {
        const prior = job(2);
        change(prior);
        assert.throws(() => choose(RUN, [prior], [archive(2)]), /ambiguous|uploaded after/iu);
    }
    const slightlyLate = archive(2, { "created_at": "2026-12-22T13:15:01Z" });
    assert.equal(choose(RUN, [job(2)], [slightlyLate]).artifact, slightlyLate);
    for (const invalid of [time(13), time(16), undefined]) {
        assert.throws(() => choose(RUN, [job(2)], [archive(2, { "created_at": invalid })]), /not created during the selected upload/u);
    }
});
