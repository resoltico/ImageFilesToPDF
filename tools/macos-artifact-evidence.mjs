import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { isDeepStrictEqual } from "node:util";
import { artifactName, nodeArtifactName } from "./artifact-files.mjs";
import { qualificationHistory } from "./github-qualification-artifacts.mjs";
import { MACOS_CHECKPOINT_ARCHIVE_LIMIT, selectMacosCheckpoint } from "./macos-checkpoint-selection.mjs";
import { isEntryPoint, root } from "./repository.mjs";

const RECEIPT = "checkpoint.json";
const INPUTS = "inputs.json";
const sha256 = (value) => createHash("sha256").update(value).digest("hex");
const digestFile = (file) => sha256(fs.readFileSync(file));

function output(file, args) {
    return execFileSync(file, args, {
        cwd: root, encoding: "utf8", timeout: 30000, env: { ...process.env, GH_TOKEN: undefined }
    }).trim();
}

function currentInputs(tarball, env) {
    const commit = output("git", ["rev-parse", "HEAD"]);
    output("git", ["diff", "--exit-code", "HEAD", "--"]);
    if (commit !== env.GITHUB_SHA || env.GITHUB_JOB !== "macos-integration" || !/^[1-9]\d*$/u.test(env.GITHUB_RUN_ID ?? "") ||
        !/^[1-9]\d*$/u.test(env.GITHUB_RUN_ATTEMPT ?? "") || !env.GITHUB_REPOSITORY) {
        throw new Error("macOS artifact evidence requires the Quality job and its exact checkout.");
    }
    if (process.platform !== "darwin" || process.arch !== "arm64" || env.RUNNER_ENVIRONMENT !== "github-hosted" ||
        env.RUNNER_OS !== "macOS" || env.RUNNER_ARCH !== "ARM64") {
        throw new Error("macOS artifact evidence requires a hosted macOS ARM64 runner.");
    }
    const macos = output("sw_vers", ["-productVersion"]);
    const npm = output("npm", ["--version"]);
    const manifest = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8"));
    if (!macos.startsWith("26.") || process.version !== `v${fs.readFileSync(path.join(root, ".node-version"), "utf8").trim()}` ||
        `npm@${npm}` !== manifest.packageManager) {
        throw new Error("macOS artifact evidence requires macOS 26 and the pinned Node and npm.");
    }
    return {
        version: 1,
        repository: env.GITHUB_REPOSITORY,
        runId: Number(env.GITHUB_RUN_ID),
        commit,
        bundles: Object.fromEntries([artifactName, nodeArtifactName].map((name) => [name, digestFile(path.join(root, "dist", name))])),
        npmTarball: digestFile(tarball),
        host: {
            macos, build: output("sw_vers", ["-buildVersion"]), image: env.ImageOS ?? "", imageVersion: env.ImageVersion ?? "",
            node: process.version, npm, homebrew: sha256(output("brew", ["list", "--versions"]).split("\n").sort().join("\n"))
        }
    };
}

export function checkpointMatches(receipt, inputs, attempt) {
    return isDeepStrictEqual(receipt, { ...inputs, attempt });
}

function reusable(inputs, env) {
    if (env.GITHUB_RUN_ATTEMPT === "1") { return false; }
    try {
        const { run, jobs, artifacts, read } = qualificationHistory("quality", env);
        const selected = selectMacosCheckpoint(run, jobs, artifacts);
        if (!selected) { return false; }
        const { job, artifact } = selected;
        const receipt = JSON.parse(read(artifact, RECEIPT, MACOS_CHECKPOINT_ARCHIVE_LIMIT));
        if (!checkpointMatches(receipt, inputs, job.run_attempt)) {
            throw new Error("The retained checkpoint does not match this checkout, package, or toolchain.");
        }
        console.log(`Reusing passed macOS artifact tests from job ${job.id}, attempt ${job.run_attempt}, artifact ${artifact.id}.`);
        return true;
    } catch (error) {
        console.error(`macOS artifact checkpoint unavailable; running the full artifact suite. ${error.message}`);
        return false;
    }
}

function evidence(mode, directory, tarball, env) {
    if (!directory || !tarball || !["prepare", "record"].includes(mode)) {
        throw new Error("Usage: macos-artifact-evidence.mjs prepare|record EVIDENCE_DIR NPM_TARBALL");
    }
    const inputs = currentInputs(tarball, env);
    const before = path.join(directory, INPUTS);
    if (mode === "prepare") {
        fs.writeFileSync(before, JSON.stringify(inputs), { flag: "wx" });
        console.log(`macOS ${inputs.host.macos} (${inputs.host.build}), Node ${inputs.host.node}, npm ${inputs.host.npm}.`);
        fs.appendFileSync(env.GITHUB_OUTPUT, `reuse=${reusable(inputs, env)}\n`);
        return;
    }
    if (!isDeepStrictEqual(JSON.parse(fs.readFileSync(before, "utf8")), inputs)) {
        throw new Error("macOS artifact inputs changed during qualification.");
    }
    fs.writeFileSync(path.join(directory, RECEIPT), JSON.stringify({ ...inputs, attempt: Number(env.GITHUB_RUN_ATTEMPT) }),
        { flag: "wx" });
}

if (isEntryPoint(import.meta.url)) {
    evidence(process.argv[2], process.argv[3], process.argv[4], process.env);
}
