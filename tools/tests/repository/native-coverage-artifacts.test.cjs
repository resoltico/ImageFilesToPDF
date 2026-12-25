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
const upload = (start, end) => [{ name: "Upload native coverage record", conclusion: "success",
    "started_at": time(start), "completed_at": time(end) }];

function fixture() {
    const jobs = [];
    const artifacts = [];
    for (const [index, [producer, name]] of Object.entries(jobsByProducer).entries()) {
        const job = {
            id: index + 10, "run_id": run.id, "run_attempt": 1, "head_sha": run.head_sha, name,
            "created_at": time(0), "started_at": time(1), "completed_at": time(2), "runner_id": 500,
            status: "completed", conclusion: "success",
            steps: upload(1, 2)
        };
        const mac = producer === "macos-coverage";
        const carried = { ...job, id: index + 20, "run_attempt": 2, "created_at": time(5) };
        const rerun = mac ? { ...carried, "started_at": time(6), "completed_at": time(7), steps: upload(6, 7) } : carried;
        jobs.push(job, rerun);
        for (const attempt of [1, 2]) {
            artifacts.push({
                id: index + attempt * 100, name: `native-coverage-${producer}-attempt-${attempt}`, expired: false,
                digest: `sha256:${"f".repeat(64)}`, "size_in_bytes": 300, "created_at": time(attempt === 1 ? 2 : 7),
                "workflow_run": { id: run.id, "head_sha": run.head_sha }
            });
        }
    }
    return { jobs, artifacts };
}

test("Quality selects exact artifacts from six original executions and the freshly rerun Mac", async () => {
    const { selectNativeCoverage } = await import("../../native-coverage-artifacts.mjs");
    const { jobs, artifacts } = fixture();
    const selected = selectNativeCoverage("quality", run, jobs.toReversed(), artifacts.toReversed());
    assert.deepEqual(Object.fromEntries(selected.map(({ producer, attempt }) => [producer, attempt])), {
        linux: 1, "linux-x64": 1, "windows-artifact": 1, "windows-console": 1, "windows-arguments": 1,
        "windows-cards": 1, "macos-coverage": 2
    });
    assert.equal(selected.find(({ producer }) => producer === "linux").artifact.id, 100);
    assert.equal(selected.find(({ producer }) => producer === "macos-coverage").artifact.id, 206);
});

test("Quality refuses failed, ambiguous or contradictory job history even with older successful evidence", async () => {
    const { selectNativeCoverage } = await import("../../native-coverage-artifacts.mjs");
    for (const [change, problem] of [
        [(jobs) => { jobs[1].conclusion = "failure"; }, /did not succeed/u],
        [(jobs) => { Object.assign(jobs[1], { "runner_id": 501 }); }, /inconsistent original/u],
        [(jobs) => { jobs.shift(); }, /inconsistent original/u],
        [(jobs) => { jobs.push({ ...jobs[1], id: 90 }); }, /ambiguous qualification job/u],
        [(jobs) => { Object.assign(jobs[1], { "head_sha": "b".repeat(40) }); }, /unexpected or ambiguous/iu]
    ]) {
        const { jobs, artifacts } = fixture();
        change(jobs);
        assert.throws(() => selectNativeCoverage("quality", run, jobs, artifacts), problem);
    }
});

test("Quality refuses missing, expired, duplicate and foreign artifacts, and verifies the archive bytes", async () => {
    const { selectNativeCoverage } = await import("../../native-coverage-artifacts.mjs");
    const { verifyArchive } = await import("../../github-qualification-artifacts.mjs");
    for (const change of [
        (artifacts) => artifacts.shift(),
        (artifacts) => { artifacts[0].expired = true; },
        (artifacts) => { artifacts[0].workflow_run.id = 99; },
        (artifacts) => { Object.assign(artifacts[0].workflow_run, { "head_sha": "b".repeat(40) }); },
        (artifacts) => artifacts.push({ ...artifacts[0], id: 999 })
    ]) {
        const { jobs, artifacts } = fixture();
        change(artifacts);
        assert.throws(() => selectNativeCoverage("quality", run, jobs, artifacts), /invalid qualification artifact/u);
    }
    const bytes = Buffer.from("abc");
    const artifact = { name: "coverage", "size_in_bytes": 3, digest: `sha256:${createHash("sha256").update(bytes).digest("hex")}` };
    assert.doesNotThrow(() => verifyArchive(artifact, bytes));
    assert.throws(() => verifyArchive(artifact, Buffer.from("xyz")), /differs from GitHub metadata/u);
    assert.throws(() => verifyArchive({ ...artifact, "size_in_bytes": 2 }, bytes), /differs from GitHub metadata/u);
});

test("Release can retain original uploads but cannot substitute previews or Quality jobs", async () => {
    const { selectNativeCoverage } = await import("../../native-coverage-artifacts.mjs");
    const { jobs, artifacts } = fixture();
    assert.throws(() => selectNativeCoverage("release", run, jobs, artifacts), /Qualify the release candidate on macOS/u);
    for (const job of jobs.filter(({ name }) => name === jobsByProducer["macos-coverage"])) {
        job.name = "Qualify the release candidate on macOS";
    }
    const selected = selectNativeCoverage("release", run, jobs, artifacts);
    assert.equal(selected.find(({ producer }) => producer === "linux").attempt, 1);
    assert.equal(selected.find(({ producer }) => producer === "macos-coverage").attempt, 2);
    jobs.at(-1).steps = [
        { name: "Upload native coverage record", conclusion: "skipped" },
        { name: "Upload form previews", conclusion: "success" }
    ];
    assert.throws(() => selectNativeCoverage("release", run, jobs, artifacts), /coverage upload did not succeed/u);
});

test("coverage matches the original upload window with a small timestamp margin", async () => {
    const { selectNativeCoverage } = await import("../../native-coverage-artifacts.mjs");
    const { jobs, artifacts } = fixture();
    Object.assign(artifacts[0], { "created_at": "2026-01-01T00:02:01Z" });
    assert.doesNotThrow(() => selectNativeCoverage("quality", run, jobs, artifacts));
    Object.assign(artifacts[0], { "created_at": "2026-01-07T00:02:00Z" });
    assert.throws(() => selectNativeCoverage("quality", run, jobs, artifacts), /not created during the selected upload/u);
});

test("Release history must be the dispatched main commit; Quality PR metadata can name a different SHA from checkout", async () => {
    const { verifyQualificationRun } = await import("../../github-qualification-artifacts.mjs");
    const repo = "owner/project";
    const releaseRun = { ...run, path: ".github/workflows/release.yml", event: "workflow_dispatch",
        "head_branch": "main", repository: { "full_name": repo } };
    const env = { GITHUB_REPOSITORY: repo, GITHUB_RUN_ID: String(run.id), GITHUB_RUN_ATTEMPT: String(run.run_attempt),
        GITHUB_EVENT_NAME: "workflow_dispatch", GITHUB_REF: "refs/heads/main", GITHUB_SHA: run.head_sha };
    assert.doesNotThrow(() => verifyQualificationRun(releaseRun, "release", env));
    for (const change of [{ "head_sha": "b".repeat(40) }, { "head_branch": "side" }, { event: "pull_request" },
        { path: ".github/workflows/quality.yml" }, { "run_attempt": run.run_attempt - 1 }]) {
        assert.throws(() => verifyQualificationRun({ ...releaseRun, ...change }, "release", env), /does not identify/u);
    }
    assert.doesNotThrow(() => verifyQualificationRun({ ...releaseRun, path: ".github/workflows/quality.yml", event: "pull_request" },
        "quality", { ...env, GITHUB_EVENT_NAME: "pull_request", GITHUB_REF: "refs/pull/69/merge", GITHUB_SHA: "b".repeat(40) }));
});
