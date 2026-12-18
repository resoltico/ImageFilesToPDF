"use strict";

const assert = require("node:assert/strict");
const { Buffer } = require("node:buffer");
const { createHash } = require("node:crypto");
const test = require("node:test");

const run = { id: 100, "head_sha": "a".repeat(40), "run_attempt": 2 };
const jobsByProducer = {
    linux: "native-coverage / linux",
    "linux-x64": "native-coverage / linux-x64",
    "windows-artifact": "native-coverage / windows (artifact)",
    "windows-console": "native-coverage / windows (console)",
    "windows-arguments": "native-coverage / windows (arguments)",
    "windows-cards": "native-coverage / windows (cards)",
    "macos-coverage": "macos-integration"
};
const time = (minute) => `2026-01-01T00:${String(minute).padStart(2, "0")}:00Z`;

function fixture() {
    const jobs = [];
    const artifacts = [];
    for (const [index, [producer, name]] of Object.entries(jobsByProducer).entries()) {
        const job = {
            id: index + 10, "run_id": run.id, "run_attempt": 1, "head_sha": run.head_sha, name,
            "created_at": time(0), "started_at": time(1), "completed_at": time(2), "runner_id": 500,
            status: "completed", conclusion: "success",
            steps: [{ name: "Run actions/upload-artifact@pin", conclusion: "success" }]
        };
        const mac = producer === "macos-coverage";
        const carried = { ...job, id: index + 20, "run_attempt": 2, "created_at": time(5) };
        const rerun = mac ? { ...carried, "started_at": time(6), "completed_at": time(7) } : carried;
        jobs.push(job, rerun);
        for (const attempt of [1, 2]) {
            artifacts.push({
                id: index + attempt * 100, name: `native-coverage-${producer}-attempt-${attempt}`, expired: false,
                digest: `sha256:${"f".repeat(64)}`, "size_in_bytes": 300, "workflow_run": { id: run.id, "head_sha": run.head_sha }
            });
        }
    }
    return { jobs, artifacts };
}

test("Quality selects exact artifacts from six original executions and the freshly rerun Mac", async () => {
    const { selectQualityCoverage } = await import("../../quality-coverage-artifacts.mjs");
    const { jobs, artifacts } = fixture();
    const selected = selectQualityCoverage(run, jobs.toReversed(), artifacts.toReversed());
    assert.deepEqual(Object.fromEntries(selected.map(({ producer, attempt }) => [producer, attempt])), {
        linux: 1, "linux-x64": 1, "windows-artifact": 1, "windows-console": 1, "windows-arguments": 1,
        "windows-cards": 1, "macos-coverage": 2
    });
    assert.equal(selected.find(({ producer }) => producer === "linux").artifact.id, 100);
    assert.equal(selected.find(({ producer }) => producer === "macos-coverage").artifact.id, 206);
});

test("Quality refuses failed, ambiguous or contradictory job history even with older successful evidence", async () => {
    const { selectQualityCoverage } = await import("../../quality-coverage-artifacts.mjs");
    for (const [change, problem] of [
        [(jobs) => { jobs[1].conclusion = "failure"; }, /did not succeed/u],
        [(jobs) => { Object.assign(jobs[1], { "runner_id": 501 }); }, /inconsistent original/u],
        [(jobs) => { jobs.shift(); }, /inconsistent original/u],
        [(jobs) => { jobs.push({ ...jobs[1], id: 90 }); }, /ambiguous Quality job/u],
        [(jobs) => { Object.assign(jobs[1], { "head_sha": "b".repeat(40) }); }, /unexpected or ambiguous/iu]
    ]) {
        const { jobs, artifacts } = fixture();
        change(jobs);
        assert.throws(() => selectQualityCoverage(run, jobs, artifacts), problem);
    }
});

test("Quality refuses missing, expired, duplicate and foreign artifacts, and verifies the archive bytes", async () => {
    const { selectQualityCoverage, verifyCoverageArchive } = await import("../../quality-coverage-artifacts.mjs");
    for (const change of [
        (artifacts) => artifacts.shift(),
        (artifacts) => { artifacts[0].expired = true; },
        (artifacts) => { artifacts[0].workflow_run.id = 99; },
        (artifacts) => { Object.assign(artifacts[0].workflow_run, { "head_sha": "b".repeat(40) }); },
        (artifacts) => artifacts.push({ ...artifacts[0], id: 999 })
    ]) {
        const { jobs, artifacts } = fixture();
        change(artifacts);
        assert.throws(() => selectQualityCoverage(run, jobs, artifacts), /invalid Quality coverage artifact/u);
    }
    const bytes = Buffer.from("abc");
    const artifact = { name: "coverage", "size_in_bytes": 3, digest: `sha256:${createHash("sha256").update(bytes).digest("hex")}` };
    assert.doesNotThrow(() => verifyCoverageArchive(artifact, bytes));
    assert.throws(() => verifyCoverageArchive(artifact, Buffer.from("xyz")), /differs from GitHub metadata/u);
    assert.throws(() => verifyCoverageArchive({ ...artifact, "size_in_bytes": 2 }, bytes), /differs from GitHub metadata/u);
});
