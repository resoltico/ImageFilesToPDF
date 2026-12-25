import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createRequire } from "node:module";
import { setTimeout, clearTimeout } from "node:timers";
import { FAST_CHECK_SETTINGS, unitScope, propertyTestFiles, unitTestFiles } from "./pure-modules.mjs";
import { root } from "./repository.mjs";
import { qaEnvironment } from "./qa-environment.mjs";
import { runSelectedNpm } from "./selected-npm.mjs";

const FUZZ_RUNS = 2000;
const DEFAULT_RUNS = 100;
const FORCE_STOP_MS = 5000;
const CONCURRENCY_ARGUMENTS = 2;
const SIGNAL_EXIT_BASE = 128;
const testModes = { test: [...unitTestFiles, "tools/tests/**/*.test.cjs"], unit: unitTestFiles,
    coverage: unitTestFiles, fuzz: propertyTestFiles };

function concurrency(options) {
    if (options.length === 0) { return ""; }
    const [flag, count] = options;
    if (options.length !== CONCURRENCY_ARGUMENTS || flag !== "--concurrency" || !/^[1-9]\d*$/u.test(count) ||
        !Number.isSafeInteger(Number(count))) {
        throw new Error("The mutation gate accepts only --concurrency followed by a positive integer.");
    }
    return count;
}

function invocation(gate, options) {
    if (gate === "mutation") { return concurrency(options); }
    if (!Object.hasOwn(testModes, gate) || options.length !== 0) {
        throw new Error("Run the unit gate as test, unit, coverage, fuzz, or mutation [--concurrency N].");
    }
    return "";
}

async function run(args, env) {
    const group = process.platform !== "win32";
    const child = spawn(process.execPath, args, { cwd: root, detached: group, stdio: "inherit", env });
    let interrupted = null;
    let force = null;

    function send(signal) {
        if (!child.pid) { return; }
        try {
            if (group) { process.kill(-child.pid, signal); }
            else { child.kill(signal); }
        } catch (error) {
            if (error.code !== "ESRCH") { throw error; }
        }
    }

    function interrupt(signal) {
        if (interrupted) { send("SIGKILL"); return; }
        interrupted = signal;
        send(signal);
        force = setTimeout(() => send("SIGKILL"), FORCE_STOP_MS);
    }

    process.on("SIGINT", interrupt);
    process.on("SIGTERM", interrupt);
    try {
        const [status, signal] = await once(child, "close");
        if (interrupted && group) { send("SIGKILL"); }
        return interrupted || signal ? SIGNAL_EXIT_BASE + os.constants.signals[interrupted ?? signal] : status ?? 1;
    } finally {
        clearTimeout(force);
        process.off("SIGINT", interrupt);
        process.off("SIGTERM", interrupt);
    }
}

function expectedTests(gate) {
    const files = [...new Set(fs.globSync(testModes[gate], { cwd: root }))].sort().flatMap((file) => {
        const name = file.split(path.sep).join("/");
        if (process.platform !== "darwin" && name === "tools/tests/unit/volume-cleanup.test.cjs") {
            process.stdout.write("Skipping the macOS hdiutil cleanup cases on this host.\n");
            return [];
        }
        if (process.platform === "win32" && name === "tools/tests/repository/native-collector.test.cjs") {
            process.stdout.write("Skipping the POSIX shell and process-group collector cases on Windows.\n");
            return [];
        }
        return [path.join(root, file)];
    });
    if (files.length === 0) { throw new Error("The unit gate discovered no test files."); }
    return files;
}

function readReceipts(file, expected, allowLocalRepositorySkips) {
    const rows = fs.readFileSync(file, "utf8").trimEnd().split("\n").map((line) => JSON.parse(line));
    const remaining = new Set(expected);
    for (const { file: test, success, counts } of rows.filter(({ file: entry }) => entry !== undefined)) {
        const repositoryTest = path.relative(root, test).split(path.sep).join("/").startsWith("tools/tests/repository/");
        const allowedSkips = allowLocalRepositorySkips && repositoryTest ? counts.skipped : 0;
        if (!remaining.delete(path.normalize(test)) || success !== true || counts.passed <= 0 ||
            counts.tests !== counts.passed + allowedSkips || counts.todo || counts.cancelled || counts.failed) {
            throw new Error(`The unit gate did not execute every test in ${path.relative(root, test)}.`);
        }
    }
    const overall = rows.filter(({ file: test }) => test === undefined);
    if (remaining.size !== 0 || overall.length !== 1 || overall[0].success !== true) {
        throw new Error("The unit gate did not receive complete test results.");
    }
}

async function runTests(gate, directory, env) {
    const { commitSeed } = createRequire(import.meta.url)(path.join(root, FAST_CHECK_SETTINGS));
    const seed = env.IFTP_FC_SEED ?? String(commitSeed());
    const numRuns = gate === "fuzz" ? String(FUZZ_RUNS) : env.IFTP_FC_RUNS ?? String(DEFAULT_RUNS);
    process.stdout.write(`fast-check seed ${seed}, ${numRuns} cases per property\n`);
    const tests = expectedTests(gate);
    const receipts = path.join(directory, "tests.jsonl");
    const lcov = path.join(directory, "unit.lcov");
    const coverage = gate === "coverage" ? ["--experimental-test-coverage",
        ...unitScope.map((pattern) => `--test-coverage-include=${pattern}`),
        "--test-reporter=lcov", `--test-reporter-destination=${lcov}`] : [];
    const args = ["--require", FAST_CHECK_SETTINGS, "--test", "--test-reporter=spec", "--test-reporter-destination=stdout",
        "--test-reporter=./tools/unit-test-reporter.mjs", `--test-reporter-destination=${receipts}`, ...coverage, ...tests];
    const status = await run(args, { ...env, IFTP_FC_SEED: seed, IFTP_FC_RUNS: numRuns,
        IFTP_FC_FUZZ: gate === "fuzz" ? "1" : "0" });
    if (status !== 0) { return status; }
    readReceipts(receipts, tests, gate === "test" && env.IFTP_REQUIRE_STATIC_TOOLS !== "1");
    if (gate === "coverage") {
        const { lcovGaps } = await import("./coverage.mjs");
        const files = fs.globSync(unitScope, { cwd: root }).map((file) => file.split(path.sep).join("/"));
        const gaps = lcovGaps(fs.readFileSync(lcov, "utf8"), root, files);
        if (gaps.length > 0) { throw new Error(`Unit coverage is not complete:\n${gaps.map((gap) => `  ${gap}`).join("\n")}`); }
    }
    return 0;
}

function requirePinnedNpm() {
    const { packageManager } = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8"));
    const required = packageManager.replace(/^npm@/u, "");
    let selected = "";
    try {
        selected = runSelectedNpm(["--version"], root).trim();
    } catch {
        process.stderr.write(`The unit gate could not check npm. Select npm ${required} on PATH or via npm_execpath.\n`);
        process.exit(1);
    }
    if (selected !== required) {
        process.stderr.write(`The unit gate requires npm ${required}. The selected npm is ${selected}. Select the pinned npm on PATH or via npm_execpath.\n`);
        process.exit(1);
    }
}

requirePinnedNpm();
const [, , gate, ...extra] = process.argv;
const workers = invocation(gate, extra);
const scratchRoot = gate === "mutation" ? path.join(root, ".stryker-tmp") : os.tmpdir();
if (gate === "mutation") { fs.mkdirSync(scratchRoot, { recursive: true }); }
const scratch = fs.mkdtempSync(path.join(scratchRoot, "iftp-unit-gate-"));
try {
    const temporary = path.join(scratch, "worker-temp");
    fs.mkdirSync(temporary);
    const env = { ...qaEnvironment(), TMPDIR: temporary, TMP: temporary, TEMP: temporary, IFTP_TEST_TMPDIR: temporary };
    if (gate === "mutation") {
        const campaign = path.join(scratch, "campaign");
        fs.mkdirSync(campaign);
        process.exitCode = await run(["tools/mutation-local.mjs", campaign, workers], env);
    } else {
        process.exitCode = await runTests(gate, scratch, env);
    }
} finally {
    fs.rmSync(scratch, { recursive: true, force: true });
}
