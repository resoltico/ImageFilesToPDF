import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { isDeepStrictEqual } from "node:util";
import { coverageProducers } from "./native-matrix.mjs";
import { isEntryPoint } from "./repository.mjs";

const LIMIT = 8_388_608;
const EXECUTION_FIELDS = ["status", "conclusion", "started_at", "completed_at", "runner_id", "steps"];
const positive = (number) => Number.isSafeInteger(number) && number > 0;
const success = (job) => job.status === "completed" && job.conclusion === "success";

function qualityJob(producer) {
    if (producer === "macos-coverage") { return "macos-integration"; }
    if (producer.startsWith("windows-")) { return `native-coverage / windows (${producer.slice("windows-".length)})`; }
    return `native-coverage / ${producer}`;
}

function originalExecution(history, name) {
    for (let index = history.length - 1; index >= 0; index -= 1) {
        const job = history[index];
        const [created, started, completed] = ["created_at", "started_at", "completed_at"].map((key) => Date.parse(job[key]));
        if (![created, started, completed].every(Number.isFinite) || started > completed) {
            throw new Error(`Invalid Quality job timestamps: ${name}.`);
        }
        if (created <= started) { return job; }
        // Actions gives a carried job a new ID and creation time, copying the original execution's facts.
        const previous = history[index - 1];
        if (completed > created || !previous || previous.run_attempt !== job.run_attempt - 1 ||
            !EXECUTION_FIELDS.every((key) => isDeepStrictEqual(job[key], previous[key]))) {
            throw new Error(`Missing or inconsistent original Quality job execution: ${name}.`);
        }
    }
    throw new Error(`Missing original Quality job execution: ${name}.`);
}

export function selectQualityCoverage(run, jobs, artifacts) {
    const required = new Map([...coverageProducers().keys()].map((producer) => [qualityJob(producer), producer]));
    const histories = new Map([...required.keys()].map((name) => [name, new Map()]));
    for (const job of jobs.filter(({ name }) => required.has(name))) {
        const history = histories.get(job.name);
        if (job.run_id !== run.id || job.head_sha !== run.head_sha || !positive(job.id) || !positive(job.run_attempt) ||
            history.has(job.run_attempt)) {
            throw new Error(`Unexpected or ambiguous Quality job: ${job.name}.`);
        }
        history.set(job.run_attempt, job);
    }

    return [...required].map(([jobName, producer]) => {
        const history = [...histories.get(jobName).values()].toSorted((left, right) => left.run_attempt - right.run_attempt);
        const latest = history.at(-1);
        if (!latest || latest.run_attempt !== run.run_attempt || !success(latest)) {
            throw new Error(`Quality coverage job did not succeed in this attempt: ${jobName}.`);
        }
        const original = originalExecution(history, jobName);
        const name = `native-coverage-${producer}-attempt-${original.run_attempt}`;
        const matches = artifacts.filter((artifact) => artifact.name === name);
        const [artifact] = matches;
        if (!positive(original.runner_id) ||
            !original.steps?.some((step) => step.name.startsWith("Run actions/upload-artifact@") && step.conclusion === "success") ||
            matches.length !== 1 || artifact.expired !== false || !positive(artifact.id) ||
            !positive(artifact.size_in_bytes) || artifact.size_in_bytes > LIMIT ||
            !/^sha256:[a-f0-9]{64}$/u.test(artifact.digest ?? "") ||
            artifact.workflow_run?.id !== run.id || artifact.workflow_run?.head_sha !== run.head_sha) {
            throw new Error(`Missing or invalid Quality coverage artifact: ${name}.`);
        }
        return { producer, jobId: original.id, attempt: original.run_attempt, artifact };
    });
}

export function verifyCoverageArchive(artifact, bytes) {
    const digest = `sha256:${createHash("sha256").update(bytes).digest("hex")}`;
    if (bytes.length !== artifact.size_in_bytes || digest !== artifact.digest) {
        throw new Error(`Quality coverage archive differs from GitHub metadata: ${artifact.name}.`);
    }
}

function command(file, args) {
    return execFileSync(file, args, { maxBuffer: LIMIT, timeout: 60000, stdio: ["ignore", "pipe", "inherit"] });
}

function stageReport(destination, archive, producer) {
    if (command("unzip", ["-Z1", archive]).toString("utf8") !== "coverage.json\n") {
        throw new Error(`Quality coverage archive must contain exactly coverage.json: ${producer}.`);
    }
    const report = command("unzip", ["-p", archive, "coverage.json"]);
    const directory = path.join(destination, `native-coverage-${producer}`);
    fs.mkdirSync(directory);
    fs.writeFileSync(path.join(directory, "coverage.json"), report, { flag: "wx" });
}

function stageQualityCoverage(destination, { GITHUB_REPOSITORY: repo, GITHUB_RUN_ID: id, GITHUB_RUN_ATTEMPT: attempt }) {
    if (!destination || !/^[\w.-]+\/[\w.-]+$/u.test(repo ?? "") || repo.split("/").some((part) => [".", ".."].includes(part)) ||
        !/^[1-9]\d*$/u.test(id ?? "") || !/^[1-9]\d*$/u.test(attempt ?? "")) {
        throw new Error("Quality coverage staging requires a GitHub run identity and destination.");
    }
    const runEndpoint = `repos/${repo}/actions/runs/${id}`;
    const api = (endpoint, flags = []) => command("gh", ["api", ...flags, endpoint]);
    const pages = (endpoint, field) => JSON.parse(api(endpoint, ["--paginate", "--slurp"])).flatMap((page) => page[field]);
    const run = JSON.parse(api(runEndpoint));
    if (run.id !== Number(id) || run.run_attempt !== Number(attempt) || run.repository?.full_name !== repo ||
        run.path !== ".github/workflows/quality.yml" || !/^[\da-f]{40}$/u.test(run.head_sha ?? "")) {
        throw new Error("GitHub metadata does not identify this Quality workflow attempt.");
    }
    const jobs = pages(`${runEndpoint}/jobs?filter=all&per_page=100`, "jobs");
    const artifacts = pages(`${runEndpoint}/artifacts?per_page=100`, "artifacts");
    const selected = selectQualityCoverage(run, jobs, artifacts);
    fs.mkdirSync(destination);
    const scratch = fs.mkdtempSync(path.join(path.resolve(destination), ".archives-"));
    try {
        for (const { producer, jobId, attempt: sourceAttempt, artifact } of selected) {
            const bytes = api(`repos/${repo}/actions/artifacts/${artifact.id}/zip`, ["--allow-escape-sequences"]);
            verifyCoverageArchive(artifact, bytes);
            const archive = path.join(scratch, `${artifact.id}.zip`);
            fs.writeFileSync(archive, bytes, { flag: "wx" });
            stageReport(destination, archive, producer);
            console.log(`Quality coverage ${producer}: job ${jobId}, attempt ${sourceAttempt}, artifact ${artifact.id}.`);
        }
    } finally { fs.rmSync(scratch, { recursive: true, force: true }); }
}

if (isEntryPoint(import.meta.url)) {
    stageQualityCoverage(process.argv[2], process.env);
}
