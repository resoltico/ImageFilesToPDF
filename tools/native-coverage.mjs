import { randomUUID } from "node:crypto";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { validateCoverage, coverageSubject } from "./coverage-evidence.mjs";
import { nativeGaps, readV8Coverage } from "./coverage.mjs";
import { coverageProducers } from "./native-matrix.mjs";
import { nativeExcluded, nativeScope } from "./pure-modules.mjs";
import { assertNativeSuites, runNativeSuites } from "./native-suites.mjs";
import { validCoverageRun } from "./native-compiled-proof.mjs";
import { qaEnvironment } from "./qa-environment.mjs";
import { root } from "./repository.mjs";

// Take the qualification snapshot before running the suites. One shared input
// set lets the merge verify that all producers exercised the same candidate.
const read = (file) => fs.readFileSync(path.join(root, file), "utf8");
const glob = (patterns) => fs.globSync(patterns, { cwd: root }).map((file) => file.split(path.sep).join("/"));
const coverageInputs = ["tools/native-coverage.mjs", "tools/native-coverage-hook.mjs", "tools/native-instrumentation.mjs",
    "tools/native-inventory.mjs", "tools/native-compiled-proof.mjs", "tools/coverage.mjs", "tools/coverage-evidence.mjs",
    "tools/pure-modules.mjs", "tools/javascript.mjs", "tools/repository.mjs"];
const suiteInputs = [".gitattributes", ".node-version", ".npmrc", "package.json", "package-lock.json",
    ".github/workflows/native-cli.yml", ".github/workflows/quality.yml", ".github/workflows/release.yml",
    ".github/actions/native-coverage-gate/action.yml", ".github/actions/qa-dependencies/action.yml",
    "tools/github-qualification-artifacts.mjs", "tools/native-coverage-artifacts.mjs", "tools/qa-environment.mjs",
    "tools/native-matrix.mjs", "tools/native-suites.mjs",
    "tools/runner-policy.mjs", "tools/check-pdfcpu.mjs",
    "tools/build-probe.mjs", "tools/scoped-bundle.mjs", "tools/finder-floor.mjs", "tools/embedded-engine.mjs"];
function currentSubject() {
    const fixtures = fs.globSync(["tests/native/**/*", "tests/integration/**/*", "tests/unit/ports/**/*", "dist/*"],
        { cwd: root, withFileTypes: true })
        .filter((entry) => entry.isFile() || entry.isSymbolicLink())
        .map((entry) => path.relative(root, path.join(entry.parentPath, entry.name)).split(path.sep).join("/"));
    const inputs = [...glob("src/**/*.js"), ...suiteInputs, ...fixtures, ...coverageInputs];
    const commit = execFileSync("git", ["-c", `safe.directory=${root.replaceAll("\\", "/")}`, "rev-parse", "HEAD"],
        { cwd: root, encoding: "utf8" }).trim();
    return coverageSubject(commit, new Map(inputs.map((file) => [file, fs.readFileSync(path.join(root, file))])));
}

const files = glob(nativeScope).filter((file) => !nativeExcluded.includes(file));
const scope = new Map(files.map((file) => [file, read(file)]));
const producers = coverageProducers();
const subject = currentSubject();
const SHARED_COVERAGE_DIRECTORY = 0o777;

function snapshotAt(runner) { return `${runner}.subject.json`; }

function createRunner(runner, producer) {
    const destination = path.resolve(runner);
    const dist = path.join(root, "dist");
    const parent = fs.realpathSync(path.dirname(destination));
    if (parent === dist || parent.startsWith(`${dist}${path.sep}`)) {
        throw new Error("Native coverage runners must be outside dist/.");
    }
    const run = { subject, id: randomUUID(), producer };
    fs.writeFileSync(destination, `"use strict";\nrequire(${JSON.stringify(path.join(root, "src", "cli", "entry.js"))});\n`, { flag: "wx" });
    fs.writeFileSync(snapshotAt(destination), JSON.stringify(run), { flag: "wx" });
    return run;
}

function measured(directory, run) {
    if (!validCoverageRun(run, currentSubject(), run?.producer)) { throw new Error("Native coverage inputs changed during the suite."); }
    const coverage = Object.fromEntries(readV8Coverage(directory, root, (file) => scope.has(file), run));
    if (Object.keys(coverage).length === 0) { throw new Error("The native qualification run measured no candidate source."); }
    return coverage;
}

function discardUnboundSnapshots(directory) {
    // V8 also writes automatic exit dumps. Only the snapshots with compiled
    // proof can qualify a producer, so the automatic copies add no evidence.
    for (const name of fs.readdirSync(directory)) {
        if (/^coverage-\d+-\d+-\d+\.json$/u.test(name)) { fs.unlinkSync(path.join(directory, name)); }
    }
}

function coverageEnvironment(runner, raw, run) {
    const inherited = Object.fromEntries(Object.entries(qaEnvironment())
        .filter(([key]) => !/^(?:IFTP_|IMAGE_FILES_TO_PDF_|FORCE_COLOR$)/iu.test(key)));
    return { ...inherited, IFTP_TEST_CLI: runner, IFTP_TEST_FINDER: path.join(root, "dist", "Image-Files-to-PDF.jxa"),
        NODE_V8_COVERAGE: raw, IFTP_COVERAGE_RUN: JSON.stringify(run),
        NODE_OPTIONS: `--require="${path.join(root, "tools", "native-coverage-hook.mjs").replaceAll("\\", "/")}"` };
}

function qualificationHost(producer) {
    const facts = producers.get(producer);
    if (!facts || facts.platform !== process.platform || facts.arch !== process.arch) {
        throw new Error(`Unexpected native coverage producer or host: ${producer}.`);
    }
    const pinnedNode = read(".node-version").trim();
    if (process.versions.node !== pinnedNode) {
        throw new Error(`Native qualification requires Node ${pinnedNode} (running ${process.versions.node}).`);
    }
    return facts;
}

async function collect(producer, directory, ...options) {
    if (!directory || (options.length > 0 && (options.length !== 1 || options[0] !== "--keep-raw"))) {
        throw new Error("Usage: native-coverage.mjs collect PRODUCER RUN_DIR [--keep-raw]");
    }
    const keepRaw = options.length > 0;
    const facts = qualificationHost(producer);
    const output = path.resolve(directory);
    fs.mkdirSync(output, { mode: 0o755 });
    const runner = path.join(output, "runner.cjs");
    const raw = path.join(output, "v8");
    const run = createRunner(runner, producer);
    fs.mkdirSync(raw);
    if (process.platform === "linux") { fs.chmodSync(raw, SHARED_COVERAGE_DIRECTORY); }
    const environment = coverageEnvironment(runner, raw, run);
    try {
        const suites = await runNativeSuites(facts.suite, root, environment, keepRaw ? undefined : () => discardUnboundSnapshots(raw));
        assertNativeSuites(facts.suite, suites);
        const coverage = measured(raw, run);
        if (!keepRaw) { fs.rmSync(raw, { recursive: true }); }
        fs.writeFileSync(path.join(output, "coverage.json"), JSON.stringify({ producer, facts, subject, run, suites, coverage }), { flag: "wx" });
    } catch (error) {
        if (fs.existsSync(raw)) { process.stderr.write(`Native raw evidence retained at ${raw}.\n`); }
        throw error;
    }
}

function gate(directory) {
    const records = fs.readdirSync(directory, { recursive: true }).filter((file) => file.endsWith(".json")).map((file) => {
        const document = JSON.parse(fs.readFileSync(path.join(directory, file), "utf8"));
        if (file !== path.join(`native-coverage-${document.producer}`, "coverage.json")) {
            throw new Error(`Native coverage artifact and producer disagree: ${file}.`);
        }
        return document;
    });
    const verified = validateCoverage(records, { subject, scope, producers });
    const gaps = nativeGaps(verified, scope.keys(), (file) => scope.get(file));
    process.stdout.write(`Native coverage from ${records.length} records over ${scope.size} files.\n`);
    if (gaps.length > 0) {
        process.stderr.write(`Native coverage is not complete:\n${gaps.map((gap) => `  ${gap}`).join("\n")}\n`);
        process.exitCode = 1;
    }
}

const [, , command, ...args] = process.argv;
if (command === "collect") {
    await collect(...args);
} else if (command === "source") {
    createRunner(args[0], "diagnostic");
} else if (command === "diagnose") {
    const [directory, record, runner] = args;
    const run = JSON.parse(fs.readFileSync(snapshotAt(runner), "utf8"));
    if (run.producer !== "diagnostic") { throw new Error("A diagnostic runner is required."); }
    fs.writeFileSync(record, JSON.stringify({ kind: "diagnostic", run, coverage: measured(directory, run) }), { flag: "wx" });
} else if (command === "gate") {
    gate(args[0]);
} else {
    throw new Error(`Unknown native coverage command: ${command}`);
}
