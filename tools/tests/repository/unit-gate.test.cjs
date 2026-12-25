"use strict";

const assert = require("node:assert/strict");
const { execFileSync, spawn, spawnSync } = require("node:child_process");
const { createHash } = require("node:crypto");
const { once } = require("node:events");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const { setTimeout: delay } = require("node:timers/promises");

const root = path.join(__dirname, "../../..");
const gate = "tools/unit-gate.mjs";
const propertyFile = "tests/unit/probe-properties.test.cjs";

function setup(directory) {
    for (const file of [gate, "tools/unit-test-reporter.mjs", "tools/qa-environment.mjs", "tools/pure-modules.mjs",
        "tools/javascript.mjs", "tools/repository.mjs", "tools/selected-npm.mjs", "tools/mutation-local.mjs", "tools/mutation-run.mjs",
        "tools/mutation-report.mjs", "tools/mutation-test-reporter.mjs", "tests/unit/fast-check-seed.cjs", "tests/unit/fast-check-mutation.cjs",
        ".gitignore", ".node-version", "package.json", "stryker.config.mjs"]) {
        const output = path.join(directory, file);
        fs.mkdirSync(path.dirname(output), { recursive: true });
        fs.copyFileSync(path.join(root, file), output);
    }
    fs.symlinkSync(fs.realpathSync(path.join(root, "node_modules")), path.join(directory, "node_modules"), "junction");
}

function env(directory, overrides = {}) {
    const gitDir = execFileSync("git", ["rev-parse", "--absolute-git-dir"], { cwd: root, encoding: "utf8" }).trim();
    return { ...process.env, GIT_DIR: gitDir, GIT_WORK_TREE: directory,
        TMPDIR: directory, TMP: directory, TEMP: directory, ...overrides };
}

function invoke(directory, args, overrides) {
    const result = spawnSync(process.execPath, [gate, ...args], { cwd: directory, env: env(directory, overrides),
        encoding: "utf8", timeout: 30000 });
    assert.ifError(result.error);
    return result;
}

function noProbeScratch(directory) {
    assert.ok(!fs.readdirSync(directory).some((entry) => entry.startsWith("iftp-unit-gate-")));
}

test("ambient selectors and run counts do not reduce the fuzz workload or reach its test workers", () => {
    using fixture = fs.mkdtempDisposableSync(path.join(os.tmpdir(), "iftp-fuzz-gate-"));
    setup(fixture.path);
    fs.writeFileSync(path.join(fixture.path, propertyFile), `
        const assert = require("node:assert/strict");
        const test = require("node:test");
        const fc = require("fast-check");
        test("ran the complete property budget", async () => {
            assert.equal(process.env.NODE_OPTIONS, undefined);
            assert.equal(process.env.NODE_COMPILE_CACHE, undefined);
            assert.equal(process.env.NODE_DISABLE_COMPILE_CACHE, "1");
            assert.equal(process.env.NODE_V8_COVERAGE, undefined);
            let cases = 0;
            await fc.assert(fc.property(fc.integer(), () => { cases += 1; return true; }));
            assert.equal(cases, 2000);
        });
    `);
    const result = invoke(fixture.path, ["fuzz"], { NODE_OPTIONS: "--test-name-pattern=irrelevant", IFTP_FC_RUNS: "1",
        NODE_COMPILE_CACHE: path.join(fixture.path, "compiler-cache"), NODE_V8_COVERAGE: path.join(fixture.path, "v8") });
    assert.equal(result.status, 0, result.stderr + result.stdout);
    assert.match(result.stdout, /ran the complete property budget/u);
    noProbeScratch(fixture.path);
});

test("zero executed or skipped properties and reduced per-assertion case counts do not qualify", () => {
    using fixture = fs.mkdtempDisposableSync(path.join(os.tmpdir(), "iftp-fuzz-receipts-"));
    setup(fixture.path);
    const properties = path.join(fixture.path, propertyFile);
    for (const text of ["// no tests are defined", 'require("node:test").skip("empty pass", () => {});']) {
        fs.writeFileSync(properties, text);
        const result = invoke(fixture.path, ["fuzz"]);
        assert.equal(result.status, 1, result.stdout);
        assert.match(result.stderr, /did not execute every test|did not receive complete test results/u);
        noProbeScratch(fixture.path);
    }
    fs.writeFileSync(properties, `
        const test = require("node:test");
        const fc = require("fast-check");
        test("a shorter property", () => fc.assert(fc.property(fc.integer(), () => true), { numRuns: 1 }));
    `);
    const result = invoke(fixture.path, ["fuzz"]);
    assert.equal(result.status, 1, result.stderr);
    assert.match(result.stdout, /Fuzz properties use the gate's seed and case count/u);
    const diagnostic = spawnSync(process.execPath, ["--test", properties], { encoding: "utf8" });
    assert.equal(diagnostic.status, 0, diagnostic.stderr);
    noProbeScratch(fixture.path);
});

test("selectors and alternate mutation campaigns are refused before creating scratch", () => {
    using fixture = fs.mkdtempDisposableSync(path.join(os.tmpdir(), "iftp-unit-gate-options-"));
    setup(fixture.path);
    for (const options of [["invalid"], ["fuzz", "--test-name-pattern=unrelated"], ["mutation", "--dryRunOnly"],
        ["mutation", "--mutate", "src/core/probe.js"], ["mutation", "--incremental"], ["mutation", "--concurrency", "0"]]) {
        const result = invoke(fixture.path, options);
        assert.equal(result.status, 1, result.stdout);
        assert.match(result.stderr, /Run the unit gate as|only --concurrency/u);
        noProbeScratch(fixture.path);
        assert.ok(!fs.existsSync(path.join(fixture.path, ".stryker-tmp")));
    }
});

test("coverage matches native filesystem paths with Node's LCOV records", () => {
    using fixture = fs.mkdtempDisposableSync(path.join(os.tmpdir(), "iftp-unit-coverage-paths-"));
    setup(fixture.path);
    for (const file of ["tools/coverage.mjs", "tools/native-compiled-proof.mjs", "tools/native-instrumentation.mjs", "tools/native-inventory.mjs"]) {
        fs.copyFileSync(path.join(root, file), path.join(fixture.path, file));
    }
    const core = path.join(fixture.path, "src", "core");
    fs.mkdirSync(core, { recursive: true });
    fs.writeFileSync(path.join(core, "probe.js"), "module.exports = true;\n");
    fs.writeFileSync(path.join(fixture.path, propertyFile), `
        const assert = require("node:assert/strict");
        const test = require("node:test");
        test("loads the covered module", () => assert.equal(require("../../src/core/probe.js"), true));
    `);
    const result = invoke(fixture.path, ["coverage"]);
    assert.equal(result.status, 0, result.stderr + result.stdout);
    assert.match(result.stdout, /loads the covered module/u);
    noProbeScratch(fixture.path);
});

test("interrupting an active test removes only that invocation's scratch", {
    skip: process.platform === "win32", timeout: 15000
}, async (context) => {
    using fixture = fs.mkdtempDisposableSync(path.join(os.tmpdir(), "iftp-unit-interrupted-"));
    setup(fixture.path);
    const marker = path.join(fixture.path, "entered");
    const other = path.join(fixture.path, "iftp-unit-gate-other");
    fs.mkdirSync(other);
    fs.writeFileSync(path.join(fixture.path, propertyFile), `
        const test = require("node:test");
        const fs = require("node:fs");
        const os = require("node:os");
        const path = require("node:path");
        test("a property remains active", () => new Promise(() => {
            const artifact = fs.mkdtempSync(path.join(os.tmpdir(), "worker-"));
            fs.writeFileSync(process.env.QA_MARKER, artifact);
            setInterval(() => {}, 1000);
        }));
    `);
    const child = spawn(process.execPath, [gate, "fuzz"], {
        cwd: fixture.path, env: env(fixture.path, { QA_MARKER: marker }), stdio: "ignore"
    });
    context.after(() => { if (child.exitCode === null && child.signalCode === null) { child.kill("SIGKILL"); } });
    const close = once(child, "close");
    for (let attempt = 0; attempt < 100 && !fs.existsSync(marker); attempt += 1) { await delay(50); }
    assert.ok(fs.existsSync(marker), "The test worker did not actually start.");
    const artifact = fs.readFileSync(marker, "utf8");
    const owned = fs.readdirSync(fixture.path).find((entry) => entry.startsWith("iftp-unit-gate-") && entry !== path.basename(other));
    assert.equal(fs.readdirSync(fixture.path).filter((entry) => entry.startsWith("iftp-unit-gate-")).length, 2);
    child.kill("SIGINT");
    assert.deepEqual(await close, [130, null]);
    assert.ok(artifact.startsWith(path.join(fixture.path, owned) + path.sep), "The gate must own the worker's temp directory.");
    assert.ok(!fs.existsSync(artifact));
    assert.deepEqual(fs.readdirSync(fixture.path).filter((entry) => entry.startsWith("iftp-unit-gate-")),
        [path.basename(other)]);
});

function setupMutation(directory) {
    setup(directory);
    fs.mkdirSync(path.join(directory, "src/core"), { recursive: true });
    fs.writeFileSync(path.join(directory, "src/core/probe.js"), "module.exports = true;\n");
    fs.mkdirSync(path.join(directory, "tools/tests/unit"), { recursive: true });
    fs.writeFileSync(path.join(directory, "tools/tests/unit/probe.test.cjs"),
        'require("node:test")("another declared test", () => {});\n');
    const reports = path.join(directory, "reports", "mutation");
    fs.mkdirSync(reports, { recursive: true });
    const stale = path.join(reports, "report.json");
    fs.writeFileSync(stale, '{"stale":"unrelated run"}\n');
    return stale;
}

test("a real local campaign verifies and retains its own report, independent of stale files", () => {
    using fixture = fs.mkdtempDisposableSync(path.join(os.tmpdir(), "iftp-mutation-gate-"));
    const stale = setupMutation(fixture.path);
    const other = path.join(fixture.path, ".stryker-tmp", "other-run");
    fs.mkdirSync(other, { recursive: true });
    fs.writeFileSync(path.join(other, "owned"), "another invocation's work");
    fs.writeFileSync(path.join(fixture.path, propertyFile), `
        const assert = require("node:assert/strict");
        const fs = require("node:fs");
        const os = require("node:os");
        const path = require("node:path");
        const test = require("node:test");
        test("the BooleanLiteral mutation fails", () => {
            assert.ok(process.env.IFTP_TEST_TMPDIR, "mutation fixtures need an owned scratch directory");
            assert.equal(fs.realpathSync(process.env.IFTP_TEST_TMPDIR), fs.realpathSync(os.tmpdir()));
            fs.writeFileSync(path.join(process.env.IFTP_TEST_TMPDIR, "fixture"), "owned by this campaign");
            assert.equal(fs.existsSync("reports/mutation/report.json"), false);
            assert.equal(fs.existsSync(".stryker-tmp/other-run/owned"), false);
            assert.equal(require("../../src/core/probe.js"), true);
        });
    `);
    const result = invoke(fixture.path, ["mutation", "--concurrency", "1"]);
    assert.equal(result.status, 0, result.stderr + result.stdout);
    const resultLine = result.stdout.split("\n").find((line) => line.startsWith("Mutation result: "));
    const record = JSON.parse(resultLine.slice("Mutation result: ".length));
    assert.equal(record.outcome, "passed");
    assert.equal(record.metrics.killed, 1);
    assert.equal(record.metrics.totalMutants, 1);
    assert.equal(record.metrics.mutationScore, 100);
    assert.equal(fs.readFileSync(stale, "utf8"), '{"stale":"unrelated run"}\n');
    const report = fs.readFileSync(path.join(record.directory, "report.json"));
    assert.equal(createHash("sha256").update(report).digest("hex"), record.reportDigest);
    assert.deepEqual(fs.readdirSync(path.join(fixture.path, ".stryker-tmp")), ["other-run"]);
    assert.equal(fs.readFileSync(path.join(other, "owned"), "utf8"), "another invocation's work");
});

test("a runner that emits no new report cannot present stale evidence as its result", () => {
    using fixture = fs.mkdtempDisposableSync(path.join(os.tmpdir(), "iftp-mutation-no-report-"));
    const stale = setupMutation(fixture.path);
    fs.writeFileSync(path.join(fixture.path, "tools/mutation-run.mjs"),
        "export const mutationInputs = () => ({ files: new Map(), testSources: new Map() });\nexport const runMutation = () => undefined;\n");
    const result = invoke(fixture.path, ["mutation"]);
    assert.equal(result.status, 1, result.stdout);
    assert.match(result.stderr, /ENOENT:[^\n]+report\.json/u);
    assert.doesNotMatch(result.stdout, /Mutation result:/u);
    assert.equal(fs.readFileSync(stale, "utf8"), '{"stale":"unrelated run"}\n');
    assert.deepEqual(fs.readdirSync(path.join(fixture.path, ".stryker-tmp")), []);
});

test("a real TAP campaign refuses an empty file or a partly skipped or todo baseline", () => {
    using fixture = fs.mkdtempDisposableSync(path.join(os.tmpdir(), "iftp-mutation-baseline-"));
    const stale = setupMutation(fixture.path);
    const other = path.join(fixture.path, "tools/tests/unit/probe.test.cjs");
    fs.writeFileSync(path.join(fixture.path, propertyFile), `
        const assert = require("node:assert/strict");
        const test = require("node:test");
        test("kills the only mutant", () => assert.equal(require("../../src/core/probe.js"), true));
    `);
    for (const source of ["// Empty test file",
        'const test = require("node:test"); test("passes", () => {}); test.skip("skipped", () => {});',
        'const test = require("node:test"); test("passes", () => {}); test.todo("todo");']) {
        fs.writeFileSync(other, source);
        const result = invoke(fixture.path, ["mutation", "--concurrency", "1"]);
        assert.equal(result.status, 1, result.stderr + result.stdout);
        assert.match(result.stdout + result.stderr, /The mutation baseline did not execute every test in .*probe\.test\.cjs/u);
        assert.doesNotMatch(result.stdout, /Mutation result:/u);
        assert.deepEqual(fs.readdirSync(path.dirname(stale)), ["report.json"]);
    }
});

test("the unit gate refuses the selected older npm before creating scratch space or running tests", () => {
    using directory = fs.mkdtempDisposableSync(path.join(os.tmpdir(), "iftp-unit-gate-test-"));
    const older = path.join(directory.path, "npm-older.cjs");
    fs.writeFileSync(older, 'if (process.argv[2] !== "--version") { process.exit(2); } console.log("11.9.0");');
    const wrapperVariable = "npm_execpath";
    const missingScratch = path.join(directory.path, "missing");
    const result = spawnSync(process.execPath, [path.join(__dirname, "../../unit-gate.mjs"), "test"], {
        env: { ...process.env, [wrapperVariable]: older, TMPDIR: missingScratch, TMP: missingScratch, TEMP: missingScratch },
        encoding: "utf8"
    });
    assert.equal(result.status, 1);
    assert.equal(result.stdout, "");
    assert.match(result.stderr, /^The unit gate requires npm \d+\.\d+\.\d+\. The selected npm is 11\.9\.0\. Select the pinned npm on PATH or via npm_execpath\.\r?\n$/u);
    assert.deepEqual(fs.readdirSync(directory.path), ["npm-older.cjs"]);
});
