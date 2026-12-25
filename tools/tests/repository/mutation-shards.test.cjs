"use strict";

const assert = require("node:assert/strict");
const { createHash } = require("node:crypto");
const { execFileSync } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");

const SHARDS = ["1", "2", "3", "4"];
const SOURCE = "const enabled = true;\nconst locked = false;\n";
const MUTATOR = "BooleanLiteral";
const SUBJECT = { commit: "a".repeat(40), runId: "123", attempt: "1",
    inputDigest: "b".repeat(64), planDigest: "c".repeat(64), toolchain: { node: "26.0.0" } };
const packages = require("../../../package.json");
const stryker = packages.devDependencies["@stryker-mutator/core"];
const THRESHOLDS = { high: 100, low: 100, break: 100 };
const CHECKS = new Map([
    ["tests/unit/alpha.test.cjs", "// alpha checks\n"],
    ["tools/tests/unit/beta.test.cjs", "// beta checks\n"]
]);
const sha256 = (text) => createHash("sha256").update(text, "utf8").digest("hex");
const sourceFile = (shard) => `src/fixture-${shard}.js`;

function expectedMutants() {
    return [
        { id: "0", mutatorName: MUTATOR, replacement: "false",
            location: { start: { line: 1, column: 17 }, end: { line: 1, column: 21 } } },
        { id: "1", mutatorName: MUTATOR, replacement: "true",
            location: { start: { line: 2, column: 16 }, end: { line: 2, column: 21 } } }
    ];
}

function keyOracle(file, mutation) {
    const { start, end } = mutation.location;
    return JSON.stringify([file, start.line, start.column, end.line, end.column, mutation.mutatorName, mutation.replacement]);
}

function configuration(file) {
    return { incremental: false, ignoreStatic: false, testRunner: "tap", coverageAnalysis: "perTest",
        timeoutMS: 20000, timeoutFactor: 1.5, disableTypeChecks: true, disableBail: false,
        allowEmpty: false, dryRunOnly: false, inPlace: false, symlinkNodeModules: false, cleanTempDir: "always",
        ignorePatterns: [".stryker-tmp", "reports", ".DS_Store", "*.log"],
        checkers: [], ignorers: [], mutator: { plugins: null, excludedMutations: [], legacyDecorators: true },
        tap: { nodeArgs: ["-r", "./tests/unit/fast-check-mutation.cjs", "--test-reporter=./tools/mutation-test-reporter.mjs"],
            testFiles: ["tests/unit/**/*.test.cjs", "tools/tests/unit/**/*.test.cjs"], forceBail: true },
        mutate: [file], thresholds: { ...THRESHOLDS }
    };
}

function reportFor(shard) {
    const file = sourceFile(shard);
    const reverse = Number(shard) % 2 === 0;
    const tests = Object.fromEntries([...CHECKS].map(([name, source], index) => {
        const id = String(reverse ? 1 - index : index);
        return [name, { source, tests: [{ id, name }] }];
    }));
    const firstTest = reverse ? "1" : "0";
    const secondTest = reverse ? "0" : "1";
    return {
        schemaVersion: "1.0", framework: { name: "StrykerJS", version: stryker },
        thresholds: { ...THRESHOLDS }, config: configuration(file), projectRoot: "/fixture",
        testFiles: tests,
        files: { [file]: { language: "javascript", source: SOURCE, mutants: expectedMutants().map((entry, index) => {
            const timeout = reverse && index === 1;
            const coverage = [index === 0 ? firstTest : secondTest];
            return { ...entry, status: timeout ? "Timeout" : "Killed",
                coveredBy: coverage, ...(timeout ? { statusReason: "Hit limit reached (101/100)" } : { killedBy: coverage }) };
        }) } }
    };
}

test("mutation evidence can identify its toolchain with an empty executable search path", () => {
    const temporary = fs.mkdtempSync(path.join(os.tmpdir(), "iftp-mutation-toolchain-"));
    try {
        const npm = packages.packageManager.slice("npm@".length);
        const entry = path.join(temporary, "npm-cli.cjs");
        fs.writeFileSync(entry, `console.log(${JSON.stringify(npm)});\n`);
        const output = execFileSync(process.execPath, ["--input-type=module", "--eval",
            'import { mutationToolchain } from "./tools/mutation-shards.mjs"; console.log(JSON.stringify(mutationToolchain()));'],
        { cwd: path.join(__dirname, "../../.."), encoding: "utf8", env: { ...process.env, PATH: "", "npm_execpath": entry } });
        assert.deepEqual(JSON.parse(output), {
            node: process.versions.node, npm, stryker, platform: process.platform, arch: process.arch
        });
    } finally { fs.rmSync(temporary, { recursive: true, force: true }); }
});

function record(shard, report = reportFor(shard)) {
    const reportText = JSON.stringify(report);
    return { reportText, evidence: { subject: { ...SUBJECT }, shard, reportDigest: sha256(reportText) } };
}

function fixture() {
    const expected = new Map(SHARDS.map((shard) => {
        const file = sourceFile(shard);
        const mutants = expectedMutants().map((mutant) => keyOracle(file, mutant));
        return [shard, new Map([[file, { source: SOURCE, mutants }]])];
    }));
    return { plan: { subject: SUBJECT, shards: expected, testSources: CHECKS }, records: SHARDS.map((shard) => record(shard)) };
}

function changeFirst(records, change) {
    const [first, ...rest] = records;
    const report = JSON.parse(first.reportText);
    change(report, report.files[sourceFile("1")]);
    return [record("1", report), ...rest];
}

test("canonical keys agree with independently declared locations and distinguish the mutated source file", async () => {
    const { mutantKey } = await import("../../mutation-report.mjs");
    const file = sourceFile("1");
    const [mutation] = expectedMutants();
    const raw = { ...mutation, location: { start: { line: 0, column: 16 }, end: { line: 0, column: 20 } } };
    assert.equal(mutantKey(file, mutation), '["src/fixture-1.js",1,17,1,21,"BooleanLiteral","false"]');
    assert.equal(mutantKey(file, raw, 1), keyOracle(file, mutation));
    assert.notEqual(mutantKey(sourceFile("2"), mutation), mutantKey(file, mutation));
});

test("four complete shard reports merge once with resolved independent test references", async () => {
    const { verifyMutationReports } = await import("../../mutation-report.mjs");
    const { plan, records } = fixture();
    const merged = verifyMutationReports(plan, [...records].reverse());
    const files = Object.values(merged.files);
    const mutants = files.flatMap((file) => file.mutants);
    const tests = new Map(Object.values(merged.testFiles).flatMap((file) => file.tests.map(({ id, name }) => [id, name])));
    assert.deepEqual(Object.keys(merged.files).sort(), SHARDS.map(sourceFile));
    assert.deepEqual(merged.thresholds, THRESHOLDS);
    assert.equal(mutants.length, 8);
    assert.equal(new Set(mutants.map(({ id }) => id)).size, mutants.length);
    assert.equal(mutants.filter(({ status }) => status === "Timeout").length, 2);
    for (const { coveredBy, killedBy, replacement, status } of mutants) {
        const name = [...CHECKS.keys()][replacement === "false" ? 0 : 1];
        assert.deepEqual(coveredBy.map((id) => tests.get(id)), [name]);
        if (status === "Killed") { assert.deepEqual(killedBy.map((id) => tests.get(id)), [name]); }
    }
});

test("a missing, duplicate or unassigned shard cannot contribute a passing report", async () => {
    const { verifyMutationReports } = await import("../../mutation-report.mjs");
    const { plan, records } = fixture();
    assert.throws(() => verifyMutationReports(plan, records.slice(1)), /Expected every mutation shard/u);
    assert.throws(() => verifyMutationReports(plan, [records[0], records[0], ...records.slice(2)]), /Missing, duplicate or unexpected mutation shard/u);
    assert.throws(() => verifyMutationReports(plan, [record("5"), ...records.slice(1)]), /Missing, duplicate or unexpected mutation shard/u);
});

test("missing and same-count altered mutants cannot satisfy the independently planned universe", async () => {
    const { verifyMutationReports } = await import("../../mutation-report.mjs");
    const { plan, records } = fixture();
    const changed = [
        (_report, file) => { file.mutants.pop(); },
        (_report, file) => { file.mutants[1] = { ...file.mutants[0], id: file.mutants[1].id }; },
        (_report, file) => { file.mutants[1].replacement = "0"; },
        (_report, file) => { file.mutants[1].location.start.column += 1; }
    ];
    for (const change of changed) {
        assert.throws(() => verifyMutationReports(plan, changeFirst(records, change)), /The mutation inventory changed/u);
    }
    const duplicateId = changeFirst(records, (_report, file) => { file.mutants[1].id = file.mutants[0].id; });
    assert.throws(() => verifyMutationReports(plan, duplicateId), /Duplicate or invalid mutant ID/u);
    const wrongFile = changeFirst(records, (report, file) => { report.files = { [sourceFile("2")]: file }; });
    assert.throws(() => verifyMutationReports(plan, wrongFile), /The mutation report files changed/u);
});

test("mutation evidence binds each report to the complete subject and exact report bytes", async () => {
    const { verifyMutationReports } = await import("../../mutation-report.mjs");
    const { plan, records } = fixture();
    const [first, ...rest] = records;
    for (const field of Object.keys(SUBJECT)) {
        const value = field === "toolchain" ? { ...SUBJECT.toolchain, node: "26.0.1" } : "different";
        const stale = { ...first, evidence: { ...first.evidence, subject: { ...SUBJECT, [field]: value } } };
        assert.throws(() => verifyMutationReports(plan, [stale, ...rest]), /The mutation evidence subject changed/u);
    }
    const tampered = { ...first, reportText: `${first.reportText}\n` };
    assert.throws(() => verifyMutationReports(plan, [tampered, ...rest]), /The mutation report digest does not match/u);
    const modified = changeFirst(records, (_report, file) => { file.source += "\n"; });
    assert.throws(() => verifyMutationReports(plan, modified), /source/iu);
});

test("the 100-percent gate refuses non-detections, invalid statuses and weakened thresholds", async () => {
    const { verifyMutationReports } = await import("../../mutation-report.mjs");
    const { plan, records } = fixture();
    for (const status of ["Pending", "Ignored", "Unknown"]) {
        const altered = changeFirst(records, (_report, file) => { file.mutants[0].status = status; });
        assert.throws(() => verifyMutationReports(plan, altered), /nonterminal or unsupported status/u, status);
    }
    for (const status of ["RuntimeError", "CompileError", "Survived", "NoCoverage"]) {
        const altered = changeFirst(records, (_report, file) => { file.mutants[0].status = status; });
        assert.throws(() => verifyMutationReports(plan, altered), /Mutation gate failed/u, status);
    }
    const loosened = changeFirst(records, (report) => {
        report.thresholds.break = 99;
        report.config.thresholds.break = 99;
    });
    assert.throws(() => verifyMutationReports(plan, loosened), /threshold|config/iu);
});

test("every shard must use the exact test files, bytes and resolvable local test references", async () => {
    const { verifyMutationReports } = await import("../../mutation-report.mjs");
    const { plan, records } = fixture();
    const [name] = CHECKS.keys();
    const wrongTest = changeFirst(records, (report) => { report.testFiles[name].source += "\n"; });
    assert.throws(() => verifyMutationReports(plan, wrongTest), /The mutation report test source changed/u);
    const substitutedTest = changeFirst(records, (report) => {
        report.testFiles["tests/unit/alternate.test.cjs"] = report.testFiles[name];
        delete report.testFiles[name];
    });
    assert.throws(() => verifyMutationReports(plan, substitutedTest), /test/iu);
    const wrongReference = changeFirst(records, (_report, file) => { file.mutants[0].killedBy = ["unknown"]; });
    assert.throws(() => verifyMutationReports(plan, wrongReference), /Unknown test reference/u);
});

test("dynamic timeouts require covering tests and report their distinct observed reasons", async () => {
    const { verifyMutationReports, timeoutMetrics } = await import("../../mutation-report.mjs");
    const { plan, records } = fixture();
    const [first, second, third, fourth] = records;
    const secondReport = JSON.parse(second.reportText);
    const [, timeout] = secondReport.files[sourceFile("2")].mutants;
    delete timeout.coveredBy;
    assert.throws(() => verifyMutationReports(plan, [first, record("2", secondReport), third, fourth]),
        /dynamic mutation timeout has no covering test evidence/u);
    timeout.coveredBy = ["1"];
    const merged = verifyMutationReports(plan, [first, record("2", secondReport), third, fourth]);
    assert.deepEqual(timeoutMetrics(merged), { hitLimit: 2, wallOrUnclassified: 0 });
    for (const reason of [undefined, "The runner stopped.", "Hit limit reached", "Hit limit reached (100/100)",
        ["Hit limit reached (101/100)"], "Hit limit reached (9007199254740992/100)"]) {
        timeout.statusReason = reason;
        assert.throws(() => verifyMutationReports(plan, [first, record("2", secondReport), third, fourth]),
            /score 100%.*1 wall or unclassified timeouts/u);
    }
});

test("a failed mutation report remains available for retention without entering exception output", async () => {
    const { inspect } = require("node:util");
    const { assertMutationQuality } = await import("../../mutation-report.mjs");
    const report = reportFor("1");
    const [mutant] = report.files[sourceFile("1")].mutants;
    mutant.status = "RuntimeError";
    mutant.statusReason = "A large private report body";
    assert.throws(() => assertMutationQuality(report), (error) => {
        assert.match(error.message, /1 runtime errors/u);
        assert.equal(error.report, report);
        assert.doesNotMatch(inspect(error), /A large private report body|\breport:/u);
        return true;
    });
});
