"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");

/*
 * The gate applied to the real repository. These are the entry points the
 * `npm run lint` script calls, so a break in the wiring — not just in a rule —
 * is caught here too.
 */

test("the Finder launcher, UI and engine name only their declared executables", async () => {
    const { MAC_PS, MAC_OSASCRIPT } = await import("../../../src/core/system-executables.js");
    const { executablePathsIn } =
        await import("../../../tools/lint/source-rules.mjs");
    const { embeddedFinderUIIn, embeddedEngineIn } = await import("../../../tools/embedded-engine.mjs");
    const { parseScript, syntaxNodes } = await import("../../../tools/javascript.mjs");
    const { ECMASCRIPT_TARGET, renderRelease } = await import("../../../tools/release.mjs");
    const literals = (source) => [...syntaxNodes(parseScript(source, ECMASCRIPT_TARGET))]
        .filter((node) => node.type === "Literal" && typeof node.value === "string");
    const pathsIn = (source) => [...new Set(literals(source)
        .flatMap(({ value }) => executablePathsIn(JSON.stringify(value))))].sort();
    const release = await renderRelease();
    const ui = embeddedFinderUIIn(release, ECMASCRIPT_TARGET);
    const engine = embeddedEngineIn(release, ECMASCRIPT_TARGET);
    assert.ok(ui && engine);
    const systemExecutables = [MAC_PS, MAC_OSASCRIPT].sort();
    const launcherPaths = pathsIn(release);
    assert.ok(launcherPaths.includes(MAC_OSASCRIPT));
    assert.ok(launcherPaths.every((file) => systemExecutables.includes(file)));
    assert.deepEqual(pathsIn(ui.source), []);
    assert.deepEqual(pathsIn(engine.source), systemExecutables);
});

test("the committed artifact is within the language target", async () => {
    const { checkLanguageTarget } =
        await import("../../../tools/lint/language-target.mjs");

    assert.match(await checkLanguageTarget(), /^ES\d{4}, macOS [\d.]+\+$/u);
});

test("a real source file passes the file rules", async () => {
    const { checkSourceFile } = await import("../../../tools/lint/source-rules.mjs");

    await assert.doesNotReject(() => checkSourceFile("src/core/numbers.js"));
});

test("shell scripts are checked whether or not shellcheck is present", async () => {
    // Asks the machine rather than assuming it. Forcing the installed branch
    // passes on a developer's Mac and fails on a runner that does not have
    // shellcheck, which is every Linux runner here.
    const { checkShellScripts, hasShellcheck } =
        await import("../../../tools/lint/shell-rules.mjs");
    const installed = hasShellcheck();

    assert.equal(typeof installed, "boolean");
    assert.match(await checkShellScripts(false), /shellcheck not installed, skipped/u);
    assert.match(
        await checkShellScripts(installed),
        installed ? /shellcheck passed/u : /not installed, skipped/u
    );
});

test("a rule list that has been emptied is itself an error", async () => {
    // A guard that no longer rejects anything still reports success, which is
    // how the whole gate once passed with both lists emptied.
    const { findLateFeatures } =
        await import("../../../tools/lint/language-target.mjs");

    assert.throws(
        () => findLateFeatures("anything", []),
        /no features left to reject/u
    );
});

test("hasShellcheck reports both outcomes", async () => {
    const { hasShellcheck } = await import("../../../tools/lint/shell-rules.mjs");

    assert.equal(hasShellcheck(() => undefined), true);
    assert.equal(hasShellcheck(() => {
        throw new Error("not installed");
    }), false);
});

test("a consistency source that states nothing is an error", async () => {
    const { extract } = await import("../../../tools/lint/consistency.mjs");

    assert.deepEqual(
        extract("version 1.2.3", /version (?<value>[\d.]+)/u, "somewhere"),
        ["somewhere", "1.2.3"]
    );
    assert.throws(
        () => extract("nothing here", /version (?<value>[\d.]+)/u, "somewhere"),
        /could not find the declared value in somewhere/u
    );
});

test("the repository's declared facts agree with each other", async () => {
    const { checkConsistency } = await import("../../../tools/lint/consistency.mjs");

    assert.match(
        await checkConsistency(),
        /^version \d+\.\d+\.\d+, node \d+\.\d+\.\d+, npm \d+\.\d+\.\d+, QA pdfcpu \d+\.\d+\.\d+, libvips \d+\.\d+\.\d+, macOS \d+\.\d+\+, https:\/\/\S+$/u
    );
});

test("the repository's own workflows pass actionlint", async () => {
    const { checkWorkflows, hasActionlint } =
        await import("../../../tools/lint/workflow-rules.mjs");

    // Exercises the real probe, not an injected one.
    assert.equal(typeof hasActionlint(), "boolean");
    assert.match(await checkWorkflows(), /^\d+ workflows/u);
});

test("required hosted static analysis refuses missing tools", () => {
    const { spawnSync } = require("node:child_process");
    const path = require("node:path");
    const result = spawnSync(process.execPath, [path.join(__dirname, "../../lint.mjs")],
        { env: { ...process.env, PATH: "", IFTP_REQUIRE_STATIC_TOOLS: "1" }, encoding: "utf8" });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /Required source analyzers unavailable: shellcheck, actionlint/u);
});

test("native shell syntax and installed workflow analyzers reject invalid files", async () => {
    const fs = require("node:fs");
    const os = require("node:os");
    const path = require("node:path");
    const { checkScript } = await import("../../lint/shell-rules.mjs");
    const { runActionlint, hasActionlint } = await import("../../lint/workflow-rules.mjs");
    using folder = fs.mkdtempDisposableSync(path.join(os.tmpdir(), "iftp-static-controls-"));
    const shell = path.join(folder.path, "invalid.sh");
    fs.writeFileSync(shell, "if true; then\n");
    assert.throws(() => checkScript(shell), /unexpected end of file/u);
    if (hasActionlint()) {
        const workflow = path.join(folder.path, "invalid.yml");
        fs.writeFileSync(workflow, "on: push\njobs:\n  example:\n    unknown-option: true\n");
        assert.throws(() => runActionlint([workflow]), /Command failed/u);
    }
});

async function requiredAnalyzersAvailable() {
    const { hasActionlint } = await import("../../lint/workflow-rules.mjs");
    const { hasShellcheck } = await import("../../lint/shell-rules.mjs");
    return hasActionlint() && hasShellcheck();
}

function populateGateFixture(folder) {
    const { cpSync, readdirSync, symlinkSync } = require("node:fs");
    const path = require("node:path");
    const root = path.resolve(__dirname, "../../..");
    const rootFiles = readdirSync(root, { withFileTypes: true }).filter((entry) => entry.isFile()).map((entry) => entry.name);
    for (const entry of [...rootFiles, ".github", "dist", "src", "tests", "tools"]) {
        cpSync(path.join(root, entry), path.join(folder, entry), { recursive: true });
    }
    symlinkSync(path.join(root, "node_modules"), path.join(folder, "node_modules"), "junction");
}

function nativeGateFixture(folder) {
    const fs = require("node:fs");
    const path = require("node:path");
    const { execFileSync, spawnSync } = require("node:child_process");
    populateGateFixture(folder);
    const root = path.resolve(__dirname, "../../..");
    const git = execFileSync("git", ["rev-parse", "--absolute-git-dir"], { cwd: root, encoding: "utf8" }).trim();
    const env = { ...process.env, GIT_DIR: git, GIT_WORK_TREE: folder };
    const run = (args, environment = env) => spawnSync(process.execPath, args, {
        cwd: folder, env: environment, encoding: "utf8", timeout: 30000
    });
    const gate = (...args) => run(["tools/native-coverage.mjs", ...args]);
    const raw = path.join(folder, "v8");
    const record = path.join(folder, "diagnostic.json");
    const prepare = (name) => {
        const runner = path.join(folder, name);
        const result = gate("source", runner);
        assert.equal(result.status, 0, result.stderr);
        return runner;
    };
    const runner = prepare("original.cjs");
    const binding = fs.readFileSync(`${runner}.subject.json`, "utf8");
    const sample = run(["--require", "./tools/native-coverage-hook.mjs", runner, "--version"],
        { ...env, NODE_V8_COVERAGE: raw, IFTP_COVERAGE_RUN: binding });
    assert.equal(sample.status, 0, sample.stderr);
    return { runner, record, prepare, gate, diagnose: (selected) => gate("diagnose", raw, record, selected) };
}

function expectNativeGateRefusal(result, pattern, file) {
    assert.equal(result.status, 1, file ?? result.stderr);
    assert.match(result.stderr, pattern, file);
}

function checkChangedInput(folder, gate, relative) {
    const fs = require("node:fs");
    const path = require("node:path");
    const input = path.join(folder, relative);
    const original = fs.readFileSync(input);
    fs.appendFileSync(input, "\n");
    expectNativeGateRefusal(gate.diagnose(gate.runner), /inputs changed during the suite/u, relative);
    fs.writeFileSync(input, original);
}

function checkVersionOnly(folder, gate) {
    const fs = require("node:fs");
    const path = require("node:path");
    const diagnostic = JSON.parse(fs.readFileSync(gate.record, "utf8"));
    const records = path.join(folder, "records");
    const producer = "macos-coverage";
    const destination = path.join(records, `native-coverage-${producer}`);
    fs.mkdirSync(destination, { recursive: true });
    const verification = { ...diagnostic, subject: diagnostic.run.subject, producer,
        facts: { platform: "darwin", arch: "arm64", suite: "macos" }, run: { ...diagnostic.run, producer } };
    fs.writeFileSync(path.join(destination, "coverage.json"), JSON.stringify(verification));
    expectNativeGateRefusal(gate.gate("gate", records), /Missing or invalid native suite completion: macos/u);
}

test("native raw coverage is bound to the collected run and a version probe is diagnostic", () => {
    const fs = require("node:fs");
    const path = require("node:path");
    const { tmpdir } = require("node:os");
    using fixture = fs.mkdtempDisposableSync(path.join(tmpdir(), "iftp-qualification-"));
    const gate = nativeGateFixture(fixture.path);
    expectNativeGateRefusal(gate.diagnose(gate.prepare("same-input.cjs")), /different qualification run/u);
    for (const relative of ["tests/native/cli/cli.test.cjs", "tests/native/engine/line-helper.test.cjs",
        "tests/native/engine/platform.test.cjs", "tests/native/engine/processes.test.cjs",
        "tests/integration/lib/receipt.cjs", ".github/workflows/native-cli.yml", "src/cli/entry.js"]) {
        checkChangedInput(fixture.path, gate, relative);
    }
    const input = path.join(fixture.path, "tests/native/cli/cli.test.cjs");
    const original = fs.readFileSync(input);
    fs.appendFileSync(input, "\n");
    expectNativeGateRefusal(gate.diagnose(gate.prepare("changed-input.cjs")), /different qualification run/u);
    fs.writeFileSync(input, original);
    const measured = gate.diagnose(gate.runner);
    assert.equal(measured.status, 0, measured.stderr);
    checkVersionOnly(fixture.path, gate);
});

function requiredGate(cwd) {
    const { spawnSync } = require("node:child_process");
    return spawnSync(process.execPath, ["tools/lint.mjs"], {
        cwd, env: { ...process.env, IFTP_REQUIRE_STATIC_TOOLS: "1" }, encoding: "utf8"
    });
}

test("the source gate refuses real composite shell syntax errors", async (context) => {
    const { mkdtempDisposableSync, readFileSync, writeFileSync } = require("node:fs");
    const { tmpdir } = require("node:os");
    const path = require("node:path");
    if (!await requiredAnalyzersAvailable()) { context.skip("Requires ShellCheck and actionlint"); return; }
    using fixture = mkdtempDisposableSync(path.join(tmpdir(), "iftp-composite-hook-"));
    populateGateFixture(fixture.path);
    const action = path.join(fixture.path, ".github/actions/source-quality/action.yml");
    const original = readFileSync(action, "utf8");
    const invalid = original.replace("run: npm run quality:source", "run: if true; then");
    assert.notEqual(invalid, original);
    writeFileSync(action, invalid);
    const result = requiredGate(fixture.path);
    assert.equal(result.status, 1, result.stderr);
    assert.match(result.stderr, /source-quality[/\\]action\.yml: composite action validation failed/u);
    assert.match(result.stderr, /shellcheck reported issue|SC10\d\d/u);
});

test("the required source gate checks quoted steps and block-style runner labels", async (context) => {
    const { mkdtempDisposableSync, readdirSync, writeFileSync } = require("node:fs");
    const { tmpdir } = require("node:os");
    const path = require("node:path");
    if (!await requiredAnalyzersAvailable()) { context.skip("Requires ShellCheck and actionlint"); return; }
    using fixture = mkdtempDisposableSync(path.join(tmpdir(), "iftp-workflow-policy-"));
    populateGateFixture(fixture.path);
    const workflows = path.join(fixture.path, ".github/workflows");
    const countWithFixture = readdirSync(workflows).filter((entry) => /\.ya?ml$/u.test(entry)).length + 1;
    const file = path.join(workflows, "policy-fixture.yml");
    const pin = "actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1";
    const check = (runner, action) => {
        writeFileSync(file, `name: policy-fixture\non: push\njobs:\n  example:\n    runs-on:${runner}\n    steps:\n      - "uses": ${action}\n`);
        return requiredGate(fixture.path);
    };
    const quotedTag = check(' "ubuntu-24.04"', "actions/checkout@v7");
    assert.equal(quotedTag.status, 1, quotedTag.stdout + quotedTag.stderr);
    assert.match(quotedTag.stderr, /policy-fixture\.yml: actions must be pinned .*actions\/checkout@v7/u);
    const floatingList = check("\n      - ubuntu-latest", `"${pin}"`);
    assert.equal(floatingList.status, 1, floatingList.stdout + floatingList.stderr);
    assert.match(floatingList.stderr, /policy-fixture\.yml: runner images must be named, not floating: ubuntu-latest/u);
    for (const runner of [' "ubuntu-24.04"', '\n      - "ubuntu-24.04"']) {
        const valid = check(runner, `"${pin}"`);
        assert.equal(valid.status, 0, valid.stdout + valid.stderr);
        assert.ok(valid.stdout.includes(`${countWithFixture} workflows, actionlint passed`), valid.stdout);
    }
});

function assertEmittedRunners(result) {
    assert.equal(result.status, 0, result.stderr);
    const [linux, windows] = result.stdout.trim().split("\n");
    assert.deepEqual(JSON.parse(linux.slice("linux=".length)).include.map(({ runner }) => runner),
        ["ubuntu-24.04-arm", "ubuntu-24.04"]);
    assert.deepEqual(JSON.parse(windows.slice("windows=".length)).runner, ["windows-11-arm"]);
}

test("the native CI producer and source gate refuse a floating generated runner", async () => {
    const { spawnSync } = require("node:child_process");
    const { mkdtempDisposableSync, readFileSync, writeFileSync } = require("node:fs");
    const { tmpdir } = require("node:os");
    const path = require("node:path");
    using fixture = mkdtempDisposableSync(path.join(tmpdir(), "iftp-matrix-policy-"));
    populateGateFixture(fixture.path);
    const emit = (mode) => spawnSync(process.execPath, ["tools/native-matrix.mjs", mode], {
        cwd: fixture.path, encoding: "utf8"
    });
    const modes = ["artifact", "coverage"];
    for (const mode of modes) { assertEmittedRunners(emit(mode)); }

    const file = path.join(fixture.path, "tools/native-matrix.mjs");
    const original = readFileSync(file, "utf8");
    const floating = original.replace('runner: "ubuntu-24.04"', 'runner: "ubuntu-latest"');
    assert.notEqual(floating, original);
    writeFileSync(file, floating);
    const rejection = /linux native matrix: runner images must be named, not floating: ubuntu-latest/u;
    for (const mode of modes) {
        const invalid = emit(mode);
        assert.equal(invalid.status, 1, invalid.stdout + invalid.stderr);
        assert.equal(invalid.stdout, "");
        assert.match(invalid.stderr, rejection);
    }
    if (await requiredAnalyzersAvailable()) {
        const invalid = requiredGate(fixture.path);
        assert.equal(invalid.status, 1, invalid.stdout + invalid.stderr);
        assert.match(invalid.stderr, rejection);
    }
});

test("nested composite actions cannot hide an unpinned reference in a quoted YAML value", async () => {
    const fs = require("node:fs");
    const os = require("node:os");
    const path = require("node:path");
    const { checkCompositeActions } = await import("../../lint/composite-actions.mjs");
    using fixture = fs.mkdtempDisposableSync(path.join(os.tmpdir(), "iftp-composite-pin-"));
    const parent = path.join(fixture.path, ".github/actions/parent");
    const nested = path.join(fixture.path, "tools/actions/child");
    fs.mkdirSync(parent, { recursive: true });
    fs.mkdirSync(nested, { recursive: true });
    const pin = "actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1";
    const actionFile = (name, action) => `name: ${name}\ndescription: Check pins.\nruns:\n  using: composite\n  steps:\n    - uses: "${action}"\n`;
    fs.writeFileSync(path.join(parent, "action.yml"), actionFile("parent", "./tools/actions/child"));
    const child = path.join(nested, "action.yaml");
    fs.writeFileSync(child, actionFile("child", pin));
    assert.match(await checkCompositeActions({ base: fixture.path, available: false }), /^composite actions checked 2/u);
    fs.writeFileSync(child, actionFile("child", "actions/checkout@v7"));
    await assert.rejects(() => checkCompositeActions({ base: fixture.path, available: false }),
        /child[/\\]action\.yaml: actions must be pinned .*actions\/checkout@v7/u);
});
