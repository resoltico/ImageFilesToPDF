"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");
const { nativeSuiteRequirements } = require("../../native-suites.mjs");

const scope = new Map([["src/pick.js", "yes\nno\n"]]);
const producers = new Map([
    ["linux", { platform: "linux", arch: "arm64", suite: "linux" }],
    ["windows-console", { platform: "win32", arch: "arm64", suite: "console" }]
]);
const summary = { tests: 2, pass: 1, skipped: 1, fail: 0, cancelled: 0, todo: 0 };
const record = (producer, subject, ran, facts = producers.get(producer)) => ({
    producer, subject, facts, run: { id: "abcdef01-6789-4234-8123-123456789abc", subject, producer },
    suites: nativeSuiteRequirements(facts.suite).map(({ name, reports, cli }) => ({ name, status: 0, tests: Array(reports).fill(summary), cli })),
    coverage: { "src/pick.js": { ran, branches: [0, 4], functions: [], decisions: [] } }
});

test("valid, disjoint reports combine and stale overlapping spans are refused before union", async () => {
    const { coverageSubject, validateCoverage } = await import("../../coverage-evidence.mjs");
    const { nativeGaps } = await import("../../coverage.mjs");
    const commit = "a".repeat(40);
    const subject = coverageSubject(commit, scope);
    const options = { subject, scope, producers };
    const linux = record("linux", subject, [[0, 4]]);
    const windows = record("windows-console", subject, [[4, 7]]);
    const verified = validateCoverage([linux, windows], options);
    const read = (file) => scope.get(file);
    assert.deepEqual(nativeGaps(verified.slice(0, 1), scope.keys(), read),
        ["src/pick.js:2: line not run", "src/pick.js:2: branch not taken"]);
    assert.deepEqual(nativeGaps(verified, scope.keys(), read), []);

    assert.throws(() => validateCoverage([linux], options), /Missing native coverage producers: windows-console/u);
    assert.throws(() => validateCoverage([linux, linux, windows], options), /duplicate native coverage producer/u);
    assert.throws(() => validateCoverage([linux, { ...windows, producer: "windows-npm" }], options),
        /Unexpected or duplicate native coverage producer/u);
    assert.throws(() => validateCoverage([linux, { ...windows, facts: linux.facts }], options), /producer facts mismatch/u);
    assert.throws(() => validateCoverage([linux, { ...windows, subject: { ...subject, commit: "b".repeat(40) } }], options),
        /coverage source mismatch/u);
    const changed = coverageSubject(commit, new Map([["src/pick.js", "yes\nup\n"]]));
    assert.throws(() => validateCoverage([linux, record("windows-console", changed, [[0, 7]])], options), /coverage source mismatch/u);
    assert.throws(() => validateCoverage([linux, { ...windows, coverage: {} }], options), /Empty or malformed native coverage/u);
    // Another producer's full coverage cannot hide an empty execution claim.
    const allLinux = record("linux", subject, [[0, 7]]);
    assert.throws(() => validateCoverage([allLinux, record("windows-console", subject, [])], options),
        /Native coverage producer ran no source: windows-console/u);
    assert.throws(() => validateCoverage([linux, record("windows-console", subject, [[0, 8]])], options), /Invalid native coverage ranges/u);
    assert.throws(() => validateCoverage([], { ...options, scope: new Map() }), /nonempty scope/u);
    assert.throws(() => coverageSubject(commit, new Map()), /scope is empty/u);
    assert.throws(() => nativeGaps([], [], read), /scope is empty/u);
});

test("a producer must bind the run and successfully complete every scheduled suite", async () => {
    const { coverageSubject, validateCoverage } = await import("../../coverage-evidence.mjs");
    const subject = coverageSubject("a".repeat(40), scope);
    const options = { subject, scope, producers };
    const linux = record("linux", subject, [[0, 4]]);
    const windows = record("windows-console", subject, [[4, 7]]);
    assert.throws(() => validateCoverage([linux, { ...windows, run: linux.run }], options), /coverage run mismatch/u);
    assert.throws(() => validateCoverage([linux, { ...windows, suites: windows.suites.slice(1) }], options), /native suite completion/u);
    const failed = { ...windows, suites: [{ ...windows.suites[0], status: 1 }, ...windows.suites.slice(1)] };
    assert.throws(() => validateCoverage([linux, failed], options), /native suite completion/u);
    linux.suites.find(({ tests }) => tests.length > 0).tests[0] = { ...summary, tests: 0 };
    assert.throws(() => validateCoverage([linux, windows], options), /native suite completion/u);
});

test("the full native CLI step rejects successful records for a restricted or incomplete case set", async () => {
    const { coverageSubject, validateCoverage } = await import("../../coverage-evidence.mjs");
    const subject = coverageSubject("a".repeat(40), scope);
    const options = { subject, scope, producers };
    const linux = record("linux", subject, [[0, 4]]);
    const windows = record("windows-console", subject, [[4, 7]]);
    const [normal] = linux.suites;
    assert.deepEqual(normal.cli, [{ caseSet: "full", cases: [
        "exact-destination", "setup", "damage", "formats", "png-counts", "selection", "publication-races", "transport", "cross-volume"
    ] }]);
    assert.equal(validateCoverage([linux, windows], options).length, 2);
    for (const cli of [[], [{ caseSet: "cross-volume", cases: ["cross-volume"] }],
        [{ caseSet: "full", cases: normal.cli[0].cases.slice(1) }]]) {
        const short = { ...linux, suites: [{ ...normal, cli }, ...linux.suites.slice(1)] };
        assert.throws(() => validateCoverage([short, windows], options), /native suite completion/u);
    }
});

test("coverage producers come from the matrix and exclude packaging", async () => {
    const { coverageProducers, nativeMatrices } = await import("../../native-matrix.mjs");
    assert.equal(nativeMatrices(false).windows.check.includes("npm"), true);
    assert.equal(nativeMatrices(true).windows.check.includes("npm"), false);
    assert.deepEqual([...coverageProducers().keys()], [
        "linux", "linux-x64", "windows-artifact", "windows-console", "windows-arguments", "windows-cards", "macos-coverage"
    ]);
});


test("a producer cannot report a decision outside the source inventory", async () => {
    const { coverageSubject, validateCoverage } = await import("../../coverage-evidence.mjs");
    const subject = coverageSubject("a".repeat(40), scope);
    const options = { subject, scope, producers };
    const linux = record("linux", subject, [[0, 4]]);
    const invalidDecision = record("windows-console", subject, [[4, 7]]);
    invalidDecision.coverage["src/pick.js"].decisions = [[1, true]];
    assert.throws(() => validateCoverage([linux, invalidDecision], options), /Invalid native coverage ranges/u);
});
