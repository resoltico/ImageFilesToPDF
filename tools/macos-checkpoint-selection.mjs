import { matchingArtifact, originalExecution, qualificationJobs, requireArtifactUpload } from "./github-qualification-artifacts.mjs";

const JOB = "macos-integration";
const LOOKUP = "Check for a passed macOS artifact suite in this run";
const TEST = "Verify the Finder client and CLI on macOS";
const UPLOAD = "Upload macOS artifact checkpoint";
const PREFIX = "macos-artifact-checkpoint-attempt-";
export const MACOS_CHECKPOINT_ARCHIVE_LIMIT = 65_536;
const TERMINAL = new Set(["success", "failure", "cancelled"]);
const UNASSIGNED = new Set(["cancelled", "skipped", "failure"]);
const checkpointName = (attempt) => `${PREFIX}${attempt}`;

function step(job, name) {
    const matches = job.steps?.filter((entry) => entry.name === name) ?? [];
    if (matches.length > 1) { throw new Error(`Ambiguous macOS checkpoint step: ${name}.`); }
    return matches[0];
}

const completed = (entry, conclusion) => entry?.status === "completed" && entry.conclusion === conclusion;
const time = (value) => typeof value === "string" ? Date.parse(value) : Number.NaN;

function verifyCheckpointTiming(job, test, upload, artifact) {
    const times = [job.started_at, test.started_at, test.completed_at, upload.started_at,
        upload.completed_at, job.completed_at].map(time);
    if (![test.number, upload.number].every((number) => Number.isSafeInteger(number) && number > 0) ||
        test.number >= upload.number || times.some((value, index) =>
            !Number.isFinite(value) || (index > 0 && value < times[index - 1]))) {
        throw new Error("macOS checkpoint was not uploaded after the artifact suite in the selected execution.");
    }
    requireArtifactUpload(artifact, job, upload);
}

function checkpointNames(artifacts, currentAttempt) {
    const names = new Set();
    const checkpoints = artifacts.filter(({ name }) => typeof name === "string" && name.startsWith(PREFIX));
    for (const { name } of checkpoints) {
        const suffix = name.slice(PREFIX.length);
        const attempt = Number(suffix);
        if (!/^[1-9]\d*$/u.test(suffix) || !Number.isSafeInteger(attempt) || attempt > currentAttempt || names.has(name)) {
            throw new Error(`Unexpected or ambiguous macOS checkpoint artifact: ${name}.`);
        }
        names.add(name);
    }
    return names;
}

function takeOriginalExecution(history, names) {
    const job = originalExecution(history, JOB);
    while (history.at(-1).run_attempt > job.run_attempt) {
        if (names.has(checkpointName(history.pop().run_attempt))) {
            throw new Error("A carried macOS checkpoint job cannot have uploaded a new checkpoint.");
        }
    }
    history.pop();
    return job;
}

function skippedArtifactSuite(job, test, upload, hasArtifact) {
    const noRunner = (job.runner_id === 0 || job.runner_id === null) &&
        job.steps?.length === 0 && UNASSIGNED.has(job.conclusion);
    const skipped = noRunner || (completed(step(job, LOOKUP), "success") && completed(test, "skipped"));
    if (skipped && (hasArtifact || (upload && !completed(upload, "skipped")))) {
        throw new Error("macOS checkpoint upload contradicts the skipped artifact suite.");
    }
    return skipped;
}

function completedArtifactSuite(job, test, upload) {
    return Number.isSafeInteger(job.runner_id) && job.runner_id > 0 && TERMINAL.has(job.conclusion) &&
        completed(test, "success") && completed(upload, "success");
}

export function selectMacosCheckpoint(run, jobs, artifacts) {
    const rows = qualificationJobs(run, jobs, [JOB]).get(JOB);
    const history = rows.filter((job) => job.run_attempt < run.run_attempt);
    const names = checkpointNames(artifacts, run.run_attempt);
    // The current attempt is the consumer. Only the contiguous prior history
    // can establish that no later execution invalidated its candidate.
    let expectedAttempt = run.run_attempt - 1;
    while (history.length > 0) {
        const latest = history.at(-1);
        if (latest.run_attempt !== expectedAttempt) {
            throw new Error("Missing prior macOS checkpoint job history.");
        }
        if (latest.status !== "completed") { return null; }
        const job = takeOriginalExecution(history, names);
        expectedAttempt = job.run_attempt - 1;
        const name = checkpointName(job.run_attempt);
        const test = step(job, TEST);
        const upload = step(job, UPLOAD);
        if (!skippedArtifactSuite(job, test, upload, names.has(name))) {
            if (!completedArtifactSuite(job, test, upload)) { return null; }
            const artifact = matchingArtifact(run, artifacts, name, MACOS_CHECKPOINT_ARCHIVE_LIMIT);
            verifyCheckpointTiming(job, test, upload, artifact);
            return { job, artifact };
        }
    }
    return null;
}
