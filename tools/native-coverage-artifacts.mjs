import fs from "node:fs";
import path from "node:path";
import { matchingArtifact, originalExecution, qualificationHistory, qualificationJobs, requireArtifactUpload } from "./github-qualification-artifacts.mjs";
import { coverageProducers } from "./native-matrix.mjs";
import { isEntryPoint } from "./repository.mjs";

const LIMIT = 8_388_608;
const COVERAGE_UPLOAD = "Upload native coverage record";

function coverageJob(producer, workflow) {
    if (producer === "macos-coverage") {
        return workflow === "release" ? "Qualify the release candidate on macOS" : "macos-integration";
    }
    if (producer.startsWith("windows-")) { return `native-coverage / windows (${producer.slice("windows-".length)})`; }
    return `native-coverage / ${producer}`;
}

export function selectNativeCoverage(workflow, run, jobs, artifacts) {
    const required = new Map([...coverageProducers().keys()].map((producer) => [coverageJob(producer, workflow), producer]));
    const histories = qualificationJobs(run, jobs, required.keys());
    return [...required].map(([jobName, producer]) => {
        const history = histories.get(jobName);
        const latest = history.at(-1);
        if (!latest || latest.run_attempt !== run.run_attempt || latest.status !== "completed" || latest.conclusion !== "success") {
            throw new Error(`Native coverage job did not succeed in this attempt: ${jobName}.`);
        }
        const original = originalExecution(history, jobName);
        const uploads = original.steps?.filter((step) => step.name === COVERAGE_UPLOAD);
        if (!(original.runner_id > 0) || uploads?.length !== 1 || uploads[0].conclusion !== "success") {
            throw new Error(`Native coverage upload did not succeed: ${jobName}.`);
        }
        const name = `native-coverage-${producer}-attempt-${original.run_attempt}`;
        const artifact = matchingArtifact(run, artifacts, name, LIMIT);
        requireArtifactUpload(artifact, original, uploads[0]);
        return { producer, jobId: original.id, attempt: original.run_attempt, artifact };
    });
}

function stageNativeCoverage(workflow, destination) {
    if (!destination || !["quality", "release"].includes(workflow)) {
        throw new Error("Native coverage staging requires a GitHub workflow (quality or release) and destination.");
    }
    const { run, jobs, artifacts, read } = qualificationHistory(workflow, process.env);
    const selected = selectNativeCoverage(workflow, run, jobs, artifacts);
    fs.mkdirSync(destination);
    for (const { producer, jobId, attempt, artifact } of selected) {
        const report = read(artifact, "coverage.json", LIMIT);
        const directory = path.join(destination, `native-coverage-${producer}`);
        fs.mkdirSync(directory);
        fs.writeFileSync(path.join(directory, "coverage.json"), report, { flag: "wx" });
        console.log(`Native coverage ${producer}: job ${jobId}, attempt ${attempt}, artifact ${artifact.id}.`);
    }
}

if (isEntryPoint(import.meta.url)) {
    stageNativeCoverage(process.argv[2], process.argv[3]);
}
