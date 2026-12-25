import assert from "node:assert/strict";
import { Buffer } from "node:buffer";
import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import config from "../stryker.config.mjs";

const require = createRequire(import.meta.url);
const stryker = require("@stryker-mutator/core/package.json");
export const strykerDependencies = createRequire(require.resolve("@stryker-mutator/core/package.json"));
const { calculateMetrics } = await import(pathToFileURL(strykerDependencies.resolve("mutation-testing-metrics")).href);

const thresholds = Object.freeze({ high: 100, low: 100, break: 100 });
export const mutatorOptions = Object.freeze({ plugins: null, excludedMutations: [], legacyDecorators: true });
const expectedOptions = Object.freeze({
    incremental: false, ignoreStatic: false, testRunner: "tap", coverageAnalysis: "perTest",
    timeoutMS: config.timeoutMS, timeoutFactor: 1.5, disableTypeChecks: true, disableBail: false,
    allowEmpty: false, dryRunOnly: false, inPlace: false, symlinkNodeModules: false, cleanTempDir: config.cleanTempDir,
    ignorePatterns: config.ignorePatterns, checkers: [], ignorers: [], mutator: mutatorOptions,
    tap: { ...config.tap, forceBail: true }, thresholds
});
const terminal = new Set(["Killed", "Timeout", "Survived", "NoCoverage", "CompileError", "RuntimeError"]);

export const digest = (bytes) => createHash("sha256").update(bytes).digest("hex");
export const strykerVersion = stryker.version;

export function mutantKey(file, mutant, base = 0) {
    const { start, end } = mutant.location;
    const coordinates = [start.line, start.column, end.line, end.column];
    assert.ok(coordinates.every((value) => Number.isSafeInteger(value) && value + base > 0),
        "Invalid mutant coordinates.");
    assert.equal(typeof mutant.mutatorName, "string", "Invalid mutant operator.");
    assert.equal(typeof mutant.replacement, "string", "Invalid mutant replacement.");
    return JSON.stringify([file, ...coordinates.map((value) => value + base), mutant.mutatorName, mutant.replacement]);
}

function testIds(report, expected) {
    assert.deepEqual(Object.keys(report.testFiles).sort(), [...expected.keys()].sort(), "The mutation report test set changed.");
    const ids = new Set();
    for (const [file, source] of expected) {
        const row = report.testFiles[file];
        assert.equal(row.source, source, "The mutation report test source changed.");
        assert.ok(Array.isArray(row.tests) && row.tests.length > 0, "A mutation test file reported no tests.");
        for (const { id, name } of row.tests) {
            assert.ok(typeof id === "string" && !ids.has(id) && typeof name === "string", "Invalid mutation test identity.");
            ids.add(id);
        }
    }
    return ids;
}

function checkReferences(mutant, ids) {
    assert.ok(terminal.has(mutant.status), "The mutation report has a nonterminal or unsupported status.");
    if (mutant.status === "Killed") {
        assert.ok(Array.isArray(mutant.killedBy) && mutant.killedBy.length > 0, "A killed mutant has no test evidence.");
    }
    if (mutant.status === "Timeout" && mutant.static !== true) {
        assert.ok(Array.isArray(mutant.coveredBy) && mutant.coveredBy.length > 0,
            "A dynamic mutation timeout has no covering test evidence.");
    }
    for (const field of ["coveredBy", "killedBy"]) {
        const references = mutant[field];
        if (references !== undefined) {
            assert.ok(Array.isArray(references) && references.every((id) => ids.has(id)), "Unknown test reference in mutation report.");
        }
    }
}

export function verifyMutationReport(assignment, testSources, report) {
    assert.ok(assignment.size > 0, "The mutation report assignment is empty.");
    assert.equal(report.schemaVersion, "1.0", "Unknown mutation report format.");
    assert.equal(report.framework.name, "StrykerJS", "Unexpected mutation framework.");
    assert.equal(report.framework.version, strykerVersion, "Unexpected mutation framework version.");
    assert.deepEqual(report.thresholds, thresholds, "The mutation report thresholds changed.");
    for (const [name, value] of Object.entries(expectedOptions)) {
        assert.deepEqual(report.config[name], value, `The mutation report configuration changed: ${name}`);
    }
    const files = [...assignment.keys()].sort();
    assert.deepEqual(report.config.mutate.toSorted(), files, "The mutation shard selection changed.");
    const reportedFiles = files.filter((file) => assignment.get(file).mutants.length > 0);
    assert.ok(reportedFiles.length > 0, "The mutation report contains no mutants.");
    assert.deepEqual(Object.keys(report.files).sort(), reportedFiles, "The mutation report files changed.");
    const ids = testIds(report, testSources);
    const mutantIds = new Set();
    for (const file of reportedFiles) {
        const expected = assignment.get(file);
        const row = report.files[file];
        assert.equal(row.source, expected.source, "The mutation report source changed.");
        const observed = row.mutants.map((mutant) => {
            assert.ok(typeof mutant.id === "string" && !mutantIds.has(mutant.id), "Duplicate or invalid mutant ID.");
            mutantIds.add(mutant.id);
            checkReferences(mutant, ids);
            return mutantKey(file, mutant);
        });
        assert.deepEqual(observed.toSorted(), expected.mutants.toSorted(), `The mutation inventory changed: ${file}`);
    }
    return report;
}

export function verifyShardReport(plan, record) {
    const { evidence, reportText } = record;
    const assignment = plan.shards.get(evidence.shard);
    assert.ok(assignment?.size, "Unexpected or empty mutation shard.");
    assert.deepEqual(evidence.subject, plan.subject, "The mutation evidence subject changed.");
    assert.equal(evidence.reportDigest, digest(reportText), "The mutation report digest does not match.");
    return verifyMutationReport(assignment, plan.testSources, JSON.parse(reportText));
}

function testDefinitions(tests) {
    return tests.map(({ name, location }) => ({ name, location })).toSorted((left, right) =>
        Buffer.compare(Buffer.from(JSON.stringify(left)), Buffer.from(JSON.stringify(right))));
}

function mergedTests(first, reports) {
    let count = 0;
    const files = {};
    for (const file of Object.keys(first.testFiles).sort()) {
        const { source, tests } = first.testFiles[file];
        const canonical = [];
        for (const test of testDefinitions(tests)) {
            canonical.push({ ...test, id: String(count) });
            count += 1;
        }
        files[file] = { source, tests: canonical };
    }
    const mappings = reports.map((report) => {
        const mapping = new Map();
        for (const [file, target] of Object.entries(files)) {
            const { tests } = report.testFiles[file];
            assert.deepEqual(testDefinitions(tests), testDefinitions(target.tests), "The mutation test identities changed.");
            const labels = new Map(target.tests.map(({ id, name, location }) => [JSON.stringify([name, location]), id]));
            assert.equal(labels.size, tests.length, "Ambiguous mutation test identities.");
            for (const { id, name, location } of tests) { mapping.set(id, labels.get(JSON.stringify([name, location]))); }
        }
        return mapping;
    });
    return { files, mappings };
}

export function mutationMetrics(report) {
    return calculateMetrics(report.files).metrics;
}

export function timeoutMetrics(report) {
    const timeouts = Object.values(report.files).flatMap(({ mutants }) => mutants.filter(({ status }) => status === "Timeout"));
    const hitLimit = timeouts.filter(({ statusReason }) => {
        const hit = typeof statusReason === "string" && /^Hit limit reached \((?<count>\d+)\/(?<limit>\d+)\)$/u.exec(statusReason);
        if (!hit) { return false; }
        const count = Number(hit.groups.count);
        return Number.isSafeInteger(count) && count > Number(hit.groups.limit);
    }).length;
    return { hitLimit, wallOrUnclassified: timeouts.length - hitLimit };
}

export function assertMutationQuality(report) {
    const metrics = mutationMetrics(report);
    const { hitLimit, wallOrUnclassified } = timeoutMetrics(report);
    if (metrics.mutationScore !== thresholds.break || metrics.totalInvalid > 0 || wallOrUnclassified > 0) {
        const summary = [`score ${metrics.mutationScore}%`, `${metrics.survived} survived`, `${metrics.noCoverage} uncovered`,
            `${metrics.runtimeErrors} runtime errors`, `${metrics.compileErrors} compile errors`,
            `${hitLimit} hit-limit timeouts`, `${wallOrUnclassified} wall or unclassified timeouts`].join(", ");
        throw Object.defineProperty(new Error(`Mutation gate failed (${summary}).`), "report", { value: report });
    }
    return metrics;
}

export function verifyMutationReports(plan, records) {
    const order = [...plan.shards.keys()].sort();
    assert.ok(order.length > 0, "The mutation shard plan is empty.");
    assert.equal(records.length, order.length, "Expected every mutation shard.");
    const byId = new Map(records.map((record) => [record.evidence.shard, record]));
    assert.deepEqual([...byId.keys()].sort(), order, "Missing, duplicate or unexpected mutation shard.");
    const reports = order.map((shard) => verifyShardReport(plan, byId.get(shard)));
    const [first] = reports;
    const tests = mergedTests(first, reports);
    let next = 0;
    const files = {};
    for (const [index, report] of reports.entries()) {
        const ids = tests.mappings[index];
        for (const [file, row] of Object.entries(report.files)) {
            assert.ok(!Object.hasOwn(files, file), "The mutation shard plan assigns one file twice.");
            const mutants = [];
            for (const mutant of row.mutants) {
                mutants.push({ ...mutant, id: String(next),
                    coveredBy: mutant.coveredBy?.map((id) => ids.get(id)),
                    killedBy: mutant.killedBy?.map((id) => ids.get(id)) });
                next += 1;
            }
            files[file] = { ...row, mutants };
        }
    }
    const merged = { ...first, files, testFiles: tests.files, config: { ...first.config, mutate: Object.keys(files).sort() } };
    assertMutationQuality(merged);
    return merged;
}
