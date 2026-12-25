import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { isDeepStrictEqual } from "node:util";

const EXECUTION_FIELDS = ["status", "conclusion", "started_at", "completed_at", "runner_id", "steps"];
const positive = (number) => Number.isSafeInteger(number) && number > 0;
const commit = /^[a-f0-9]{40}$/u;
// GitHub has timestamped a completed upload and its archive a second apart.
const ARTIFACT_CLOCK_MARGIN_MS = 2_000;

export function qualificationJobs(run, jobs, names) {
    const histories = new Map([...names].map((name) => [name, new Map()]));
    for (const job of jobs.filter(({ name }) => histories.has(name))) {
        const history = histories.get(job.name);
        if (job.run_id !== run.id || job.head_sha !== run.head_sha || !positive(job.id) || !positive(job.run_attempt) ||
            job.run_attempt > run.run_attempt || history.has(job.run_attempt)) {
            throw new Error(`Unexpected or ambiguous qualification job: ${job.name}.`);
        }
        history.set(job.run_attempt, job);
    }
    return new Map([...histories].map(([name, history]) =>
        [name, [...history.values()].toSorted((left, right) => left.run_attempt - right.run_attempt)]));
}

export function originalExecution(history, name) {
    for (let index = history.length - 1; index >= 0; index -= 1) {
        const job = history[index];
        const [created, started, completed] = ["created_at", "started_at", "completed_at"].map((key) => Date.parse(job[key]));
        if (![created, started, completed].every(Number.isFinite) || started > completed) {
            throw new Error(`Invalid qualification job timestamps: ${name}.`);
        }
        if (created <= started) { return job; }
        // A carried row has a new ID and creation time but the original execution's facts.
        const previous = history[index - 1];
        if (completed > created || !previous || previous.run_attempt !== job.run_attempt - 1 ||
            !EXECUTION_FIELDS.every((key) => isDeepStrictEqual(job[key], previous[key]))) {
            throw new Error(`Missing or inconsistent original qualification job execution: ${name}.`);
        }
    }
    throw new Error(`Missing original qualification job execution: ${name}.`);
}

export function matchingArtifact(run, artifacts, name, maxBytes) {
    const matches = artifacts.filter((artifact) => artifact.name === name);
    const [artifact] = matches;
    if (matches.length !== 1 || artifact.expired !== false || !positive(artifact.id) ||
        !positive(artifact.size_in_bytes) || artifact.size_in_bytes > maxBytes ||
        !/^sha256:[a-f0-9]{64}$/u.test(artifact.digest ?? "") ||
        artifact.workflow_run?.id !== run.id || artifact.workflow_run?.head_sha !== run.head_sha) {
        throw new Error(`Missing or invalid qualification artifact: ${name}.`);
    }
    return artifact;
}

export function requireArtifactUpload(artifact, job, upload) {
    const [created, jobStart, start, end, jobEnd] =
        [artifact.created_at, job.started_at, upload.started_at, upload.completed_at, job.completed_at].map(Date.parse);
    if (![created, jobStart, start, end, jobEnd].every(Number.isFinite) || start < jobStart || end > jobEnd || end < start ||
        created < start - ARTIFACT_CLOCK_MARGIN_MS || created > end + ARTIFACT_CLOCK_MARGIN_MS) {
        throw new Error(`Qualification archive was not created during the selected upload: ${artifact.name}.`);
    }
}

export function verifyArchive(artifact, bytes) {
    const digest = `sha256:${createHash("sha256").update(bytes).digest("hex")}`;
    if (bytes.length !== artifact.size_in_bytes || digest !== artifact.digest) {
        throw new Error(`Qualification archive differs from GitHub metadata: ${artifact.name}.`);
    }
}

function command(file, args, maxBuffer) {
    return execFileSync(file, args, { maxBuffer, timeout: 60000, stdio: ["ignore", "pipe", "pipe"] });
}

const api = (endpoint, limit, ...flags) => command("gh", ["api", ...flags, endpoint], limit);
const API_LIMIT = 8_388_608;

export function verifyQualificationRun(run, workflow, env) {
    const { GITHUB_REPOSITORY: repo, GITHUB_RUN_ID: id, GITHUB_RUN_ATTEMPT: attempt,
        GITHUB_EVENT_NAME: event, GITHUB_REF: ref, GITHUB_SHA: checkout } = env;
    const release = workflow === "release";
    if (run.id !== Number(id) || run.run_attempt !== Number(attempt) || run.repository?.full_name !== repo ||
        run.path !== `.github/workflows/${workflow}.yml` || run.event !== event || !commit.test(run.head_sha) ||
        (release && (event !== "workflow_dispatch" || ref !== "refs/heads/main" ||
            run.head_branch !== "main" || run.head_sha !== checkout))) {
        throw new Error(`GitHub metadata does not identify this ${workflow} qualification attempt.`);
    }
}

export function qualificationHistory(workflow, env) {
    const { GITHUB_REPOSITORY: repo, GITHUB_RUN_ID: id, GITHUB_RUN_ATTEMPT: attempt } = env;
    if (!["quality", "release"].includes(workflow) || !/^[\w.-]+\/[\w.-]+$/u.test(repo ?? "") ||
        repo.split("/").some((part) => [".", ".."].includes(part)) ||
        !/^[1-9]\d*$/u.test(id ?? "") || !/^[1-9]\d*$/u.test(attempt ?? "")) {
        throw new Error("Qualification artifacts require a GitHub workflow run identity.");
    }
    const endpoint = `repos/${repo}/actions/runs/${id}`;
    const pages = (resource, field) => JSON.parse(api(`${endpoint}/${resource}`, API_LIMIT, "--paginate", "--slurp"))
        .flatMap((page) => page[field]);
    const run = JSON.parse(api(endpoint, API_LIMIT));
    verifyQualificationRun(run, workflow, env);
    return {
        run,
        jobs: pages("jobs?filter=all&per_page=100", "jobs"),
        artifacts: pages("artifacts?per_page=100", "artifacts"),
        read: (artifact, member, limit) => {
            const bytes = api(`repos/${repo}/actions/artifacts/${artifact.id}/zip`, limit, "--allow-escape-sequences");
            verifyArchive(artifact, bytes);
            using scratch = fs.mkdtempDisposableSync(path.join(os.tmpdir(), "iftp-qualification-"));
            const archive = path.join(scratch.path, "evidence.zip");
            fs.writeFileSync(archive, bytes, { flag: "wx" });
            if (command("unzip", ["-Z1", archive], limit).toString("utf8") !== `${member}\n`) {
                throw new Error(`Qualification archive must contain exactly ${member}: ${artifact.name}.`);
            }
            return command("unzip", ["-p", archive, member], limit);
        }
    };
}
