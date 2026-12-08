import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { isEntryPoint, root } from "./repository.mjs";
import { mutationInputs, runMutation } from "./mutation-run.mjs";
import { qaEnvironment } from "./qa-environment.mjs";
import { mutationWeights } from "./mutation-weights.mjs";
import {
    assertMutationQuality, digest, strykerVersion,
    mutationMetrics, timeoutMetrics, verifyMutationReports, verifyShardReport
} from "./mutation-report.mjs";

export { mutantKey, verifyMutationReports } from "./mutation-report.mjs";

const shardNames = ["1", "2", "3", "4"];
const reportFile = "report.json";
const evidenceFile = "evidence.json";
const expectedFailure = 1;
const RUN_ARGUMENTS = 2;
const mutationFailureReport = path.join(root, "reports", "mutation", reportFile);
const utf8 = { cwd: root, encoding: "utf8" };

const read = (file) => fs.readFileSync(path.join(root, file), "utf8");
const command = (name, args) => execFileSync(name, args, utf8).trim();
const git = (args) => command("git", args);
const pinned = JSON.parse(read("package.json"));

function workflowIdentity() {
    const { GITHUB_RUN_ID: runId, GITHUB_RUN_ATTEMPT: attempt, GITHUB_SHA: commit } = process.env;
    const validRun = (value) => typeof value === "string" && /^[1-9]\d*$/u.test(value);
    assert.ok(validRun(runId) && validRun(attempt) && /^[\da-f]{40}$/u.test(commit ?? ""),
        "Mutation shards require a GitHub run, attempt and commit.");
    assert.equal(git(["rev-parse", "HEAD"]), commit, "Mutation checkout differs from the workflow commit.");
    return { commit, runId, attempt };
}

function checkoutDigest() {
    assert.equal(git(["status", "--porcelain=v1", "--untracked-files=normal"]), "", "Mutation shards require an unchanged checkout.");
    const files = git(["ls-tree", "-r", "--name-only", "-z", "HEAD"]).split("\0").filter(Boolean).sort();
    assert.ok(files.length > 0, "Mutation input files are empty.");
    return digest(JSON.stringify(files.map((file) => [file, digest(fs.readFileSync(path.join(root, file)))])));
}

function toolchain() {
    const { node } = process.versions;
    const npm = command("npm", ["--version"]);
    assert.equal(node, read(".node-version").trim(), "Mutation Node version differs from the repository pin.");
    assert.equal(pinned.packageManager, `npm@${npm}`, "Mutation npm version differs from the repository pin.");
    return {
        node, npm, stryker: strykerVersion, platform: process.platform, arch: process.arch,
        shellcheck: command("shellcheck", ["--version"]), actionlint: command("actionlint", ["--version"])
    };
}

function subject() {
    return { ...workflowIdentity(), inputDigest: checkoutDigest(), toolchain: toolchain() };
}

function partition(files) {
    const groups = shardNames.map((id) => ({ id, cost: 0, files: new Map() }));
    // Measured files use their observed cumulative duration. New files get
    // an estimate from the independently enumerated mutant count.
    const measured = [...files].map(([file, info]) => ({ file, info, cost: mutationWeights[file] ?? info.mutants.length }));
    for (const { file, info, cost } of measured.toSorted((first, second) => second.cost - first.cost)) {
        const group = groups.reduce((lowest, candidate) => candidate.cost < lowest.cost ? candidate : lowest);
        group.files.set(file, info);
        group.cost += cost;
    }
    for (const { files: assigned } of groups) {
        assert.ok([...assigned.values()].some(({ mutants }) => mutants.length > 0), "The mutation plan contains an empty shard.");
    }
    return new Map(groups.map(({ id, files: assigned }) => [id, assigned]));
}

export async function planMutationShards() {
    const evidence = subject();
    const { files, testSources } = await mutationInputs();
    const shards = partition(files);
    const planDigest = digest(JSON.stringify([...shards].map(([id, assigned]) => [id, [...assigned].map(
        ([file, { mutants }]) => [file, mutants.toSorted()]
    )])));
    return { subject: { ...evidence, planDigest }, testSources, shards };
}

function writeJson(file, record) {
    fs.writeFileSync(file, `${JSON.stringify(record)}\n`, { flag: "wx" });
}

async function runShard(shard, output, plan) {
    const files = plan.shards.get(shard);
    assert.ok(files, "Select a mutation shard from 1 through 4.");
    fs.mkdirSync(output, { recursive: true });
    assert.equal(fs.readdirSync(output).length, 0, "Mutation output directory must be empty.");
    const reportPath = path.join(output, reportFile);
    await runMutation(files, { tempDirName: path.resolve(output, "sandbox"),
        reporters: ["json", "clear-text", "progress"], jsonReporter: { fileName: reportPath } });
    const reportText = fs.readFileSync(reportPath, "utf8");
    const evidence = { subject: plan.subject, shard, reportDigest: digest(reportText) };
    const report = verifyShardReport(plan, { evidence, reportText });
    const metrics = mutationMetrics(report);
    if (process.exitCode) {
        assert.equal(process.exitCode, expectedFailure, "The mutation runner did not complete successfully.");
        assert.ok(metrics.mutationScore < report.thresholds.break, "The mutation runner failed outside its score gate.");
    }
    assert.deepEqual({ ...subject(), planDigest: plan.subject.planDigest }, plan.subject, "Mutation inputs changed while the shard ran.");
    writeJson(path.join(output, evidenceFile), evidence);
    assertMutationQuality(report);
    console.log(`Verified mutation shard ${shard} with ${metrics.totalMutants} mutants.`);
}

function keepMergedReport(report, plan, records) {
    fs.mkdirSync(path.dirname(mutationFailureReport), { recursive: true });
    const text = `${JSON.stringify(report)}\n`;
    fs.writeFileSync(mutationFailureReport, text, { flag: "wx" });
    writeJson(path.join(path.dirname(mutationFailureReport), evidenceFile), {
        subject: plan.subject, reportDigest: digest(text),
        shards: Object.fromEntries(records.map(({ evidence }) => [evidence.shard, evidence.reportDigest]))
    });
}

function verifyDirectory(input, plan) {
    const directory = (shard) => `mutation-shard-${shard}`;
    const entries = fs.readdirSync(input, { withFileTypes: true });
    assert.ok(entries.every((entry) => entry.isDirectory()), "Expected only mutation shard directories.");
    assert.deepEqual(entries.map(({ name }) => name).sort(), shardNames.map(directory), "Expected all four mutation shard directories.");
    const inputFile = (folder, name) => {
        const file = path.join(folder, name);
        assert.ok(fs.lstatSync(file).isFile(), "Mutation evidence must be a regular file.");
        return fs.readFileSync(file, "utf8");
    };
    const records = shardNames.map((shard) => {
        const folder = path.join(input, directory(shard));
        const evidence = JSON.parse(inputFile(folder, evidenceFile));
        assert.equal(evidence.shard, shard, "The mutation artifact name does not match its shard.");
        return { evidence, reportText: inputFile(folder, reportFile) };
    });
    try {
        const merged = verifyMutationReports(plan, records);
        keepMergedReport(merged, plan, records);
        const metrics = mutationMetrics(merged);
        const { hitLimit, wallOrUnclassified } = timeoutMetrics(merged);
        const detected = `${metrics.killed} killed, ${hitLimit} hit-limit timeouts, ${wallOrUnclassified} wall or unclassified timeouts`;
        console.log(`Verified ${metrics.totalMutants} mutants across four shards (${detected}), mutation score ${metrics.mutationScore}%.`);
    } catch (error) {
        if (error.report) { keepMergedReport(error.report, plan, records); }
        throw error;
    }
}

async function main() {
    const [, , mode, ...args] = process.argv;
    const [id, destination] = args;
    const shardRun = mode === "run" && shardNames.includes(id) && Boolean(destination) && args.length === RUN_ARGUMENTS;
    const verification = mode === "verify" && Boolean(id) && args.length === 1;
    assert.ok(shardRun || verification,
        "Usage: node tools/mutation-shards.mjs run <1|2|3|4> <output-directory> or verify <download-directory>");
    const output = path.resolve(shardRun ? destination : id);
    process.chdir(root);
    const inherited = qaEnvironment();
    for (const name of Object.keys(process.env).filter((key) => inherited[key] === undefined)) {
        delete process.env[name];
    }
    process.env.NODE_DISABLE_COMPILE_CACHE = inherited.NODE_DISABLE_COMPILE_CACHE;
    const plan = await planMutationShards();
    if (shardRun) { await runShard(id, output, plan); }
    else { verifyDirectory(output, plan); }
}

if (isEntryPoint(import.meta.url)) { await main(); }
