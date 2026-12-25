"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");
const fs = require("node:fs");
const path = require("node:path");
const { execFileSync, spawn, spawnSync } = require("node:child_process");
const { once } = require("node:events");
const { tmpdir } = require("node:os");
const { setTimeout: delay } = require("node:timers/promises");
const integration = path.resolve(__dirname, "../../../tests/integration");

function nativeGateEnvironment(folder) {
    const root = path.resolve(__dirname, "../../..");
    for (const entry of [".gitattributes", ".node-version", ".npmrc", "package.json", "package-lock.json", ".github", "dist", "src", "tests", "tools"]) {
        fs.cpSync(path.join(root, entry), path.join(folder, entry), { recursive: true });
    }
    fs.symlinkSync(path.join(root, "node_modules"), path.join(folder, "node_modules"), "junction");
    const git = execFileSync("git", ["rev-parse", "--absolute-git-dir"], { cwd: root, encoding: "utf8" }).trim();
    return { ...process.env, GIT_DIR: git, GIT_WORK_TREE: folder };
}

function expectNativeGateRefusal(result, pattern) {
    assert.equal(result.status, 1, result.stderr);
    assert.match(result.stderr, pattern);
}

function nativeCollectorFixture(folder) {
    const env = { ...nativeGateEnvironment(folder), NATIVE_TEST_NODE: process.execPath };
    // Keep the actual collector, suite runner, and V8 hook. The fixture
    // substitutes one short stage, with its own qualification subject.
    fs.writeFileSync(path.join(folder, "tools/native-matrix.mjs"), `
export function coverageProducers() {
    return new Map([["fixture", { platform: process.platform, arch: process.arch, suite: "macos" }]]);
}
`);
    fs.writeFileSync(path.join(folder, "tests/integration/macos-suite.sh"), `
set -eu
test "$#" -eq 1 && test "$1" = --source-coverage || exit 9
"$NATIVE_TEST_NODE" "$IFTP_TEST_CLI" --version
case "$NATIVE_STAGE_MODE" in
    cache)
        "$NATIVE_TEST_NODE" -e '
            const { constants, enableCompileCache } = require("node:module");
            if (enableCompileCache().status !== constants.compileCacheStatus.DISABLED ||
                Object.keys(process.env).some((key) => /^(NODE_COMPILE_CACHE|NODE_PATH)$/i.test(key))) {
                console.error("Native qualification inherited a stale Node cache or module lookup path.");
                process.exitCode = 8;
            }
        '
        ;;
    fail) exit 7 ;;
    wait)
        sleep 60 &
        peer=$!
        trap 'wait "$peer" || true; exit 143' TERM
        printf '%s\\n%s\\n' "$$" "$peer" > ready.tmp
        mv ready.tmp ready
        wait "$peer"
        ;;
esac
for report in 1 2; do
    printf '%s\\n' 'ℹ tests 1' 'ℹ pass 1' 'ℹ fail 0' 'ℹ cancelled 0' 'ℹ skipped 0' 'ℹ todo 0'
done
printf '%s\\n' 'Native CLI completed: {"caseSet":"full","cases":["exact-destination","setup","damage","formats","png-counts","selection","publication-races","transport"]}'
`);
    return {
        args: (folderName, ...options) => ["tools/native-coverage.mjs", "collect", "fixture", folderName, ...options],
        options: (mode) => ({ cwd: folder, env: { ...env, NATIVE_STAGE_MODE: mode, ...(mode === "cache" ? {
            NODE_COMPILE_CACHE: path.join(folder, "ambient-cache"),
            "nOdE_cOmPiLe_CaChE": path.join(folder, "ambient-alias"),
            NODE_DISABLE_COMPILE_CACHE: "0",
            NODE_PATH: path.join(folder, "ambient-modules")
        } : {}) } })
    };
}

function macosShellFixture(folder, script, commands) {
    const bin = path.join(folder, "bin");
    const scripts = path.join(folder, "tests", "integration");
    fs.mkdirSync(bin);
    fs.mkdirSync(scripts, { recursive: true });
    fs.copyFileSync(path.join(integration, script), path.join(scripts, script));
    const tools = { mktemp: 'exec /usr/bin/mktemp -d "$TMPDIR/$3.XXXXXX"', ...commands };
    for (const [name, body] of Object.entries(tools)) {
        fs.writeFileSync(path.join(bin, name), `#!/bin/sh\n${body}\n`, { mode: 0o700 });
    }
    return {
        scripts,
        run(args, env) {
            return spawnSync("/bin/bash", [path.join(scripts, script), ...args], {
                encoding: "utf8", timeout: 15000, env: { ...process.env, PATH: `${bin}:${process.env.PATH}`,
                    HOME: folder, TMPDIR: folder, ...env }
            });
        }
    };
}

const suiteNames = (result) =>
    [...result.stderr.matchAll(/^macOS \S+: (?<name>\S+) started$/gmu)].map(({ groups: { name } }) => name);

test("macOS qualification runs native Finder probes in artifact mode and retains the source handshake", {
    skip: process.platform === "win32"
}, () => {
    using fixture = fs.mkdtempDisposableSync(path.join(tmpdir(), "iftp-macos-mode-"));
    const { run } = macosShellFixture(fixture.path, "macos-suite.sh", {
        bash: `case "$1" in */form.sh) exit "\${TEST_FORM_STATUS:-0}" ;; esac`,
        python3: "exit 0",
        node: `case "$1" in
     -p) printf '%s\\n' "$0" ;;
     */finder-pipe.cjs) printf 'finder-pipe %s\\n' "\${2:-full}" ;;
     */npm-route.cjs) printf '%s\\n' "$2" ;;
 esac`
    });
    const tarball = path.join(fixture.path, "checked.tgz");
    const artifact = run([], { IFTP_TEST_TARBALL: tarball, NODE_V8_COVERAGE: path.join(fixture.path, "ambient") });
    assert.equal(artifact.status, 0, artifact.stderr);
    assert.equal(artifact.stdout, `finder-pipe full\n${tarball}\n`);
    const artifactSuites = ["macos", "background", "selection", "publication", "volumes", "cards", "damaged", "form", "cli",
        "hdr", "naming", "staging-recovery", "finder-launch", "finder-engine", "finder-pipe", "native-cli", "redesign",
        "foundations", "posix-process", "native-adapters", "npm-route"];
    assert.deepEqual(suiteNames(artifact), artifactSuites);

    const source = run(["--source-coverage"], { IFTP_TEST_TARBALL: tarball, TEST_FORM_STATUS: "42" });
    assert.equal(source.status, 0, source.stderr);
    assert.equal(source.stdout, "finder-pipe --source-pairing-only\n");
    const artifactOnly = ["form", "finder-launch", "finder-engine", "npm-route"];
    assert.deepEqual(suiteNames(source), artifactSuites.filter((suite) => !artifactOnly.includes(suite)));
    const failed = run([], { IFTP_TEST_TARBALL: tarball, TEST_FORM_STATUS: "42" });
    assert.equal(failed.status, 42, failed.stderr);
    assert.match(failed.stderr, /macOS artifact: form — failed \(exit 42\)/u);
    assert.equal(suiteNames(failed).at(-1), "form");
    expectNativeGateRefusal(run(["--source-coverag"], {}), /Usage: macos-suite\.sh/u);
});

test("macOS preflight names an unavailable pdfimages executable", { skip: process.platform === "win32" }, () => {
    using fixture = fs.mkdtempDisposableSync(path.join(tmpdir(), "iftp-macos-tools-"));
    const bin = path.join(fixture.path, "bin");
    fs.mkdirSync(bin);
    for (const tool of ["osascript", "vips", "vipsheader", "pdfcpu", "pdfinfo", "pdftoppm", "qpdf", "tiffcp", "exiftool"]) {
        fs.writeFileSync(path.join(bin, tool), "#!/bin/sh\nexit 0\n", { mode: 0o700 });
    }
    const fixtures = fs.readFileSync(path.join(integration, "lib", "fixtures.sh"), "utf8");
    fs.writeFileSync(path.join(fixture.path, "preflight.sh"), `${fixtures}\nrequire_tools\n`);
    const result = spawnSync("/bin/bash", ["./preflight.sh"],
        { cwd: fixture.path, encoding: "utf8", env: { PATH: "./bin" } });
    assert.ifError(result.error);
    expectNativeGateRefusal(result, /^Required macOS test tool is missing: pdfimages\n$/u);
});

test("cross-volume qualification refuses an unavailable APFS volume", {
    skip: process.platform === "win32"
}, () => {
    using fixture = fs.mkdtempDisposableSync(path.join(tmpdir(), "iftp-macos-volume-"));
    const { scripts, run } = macosShellFixture(fixture.path, "volumes.sh", {
        hdiutil: "printf '%s\\n' \"$*\" >&2; exit 33"
    });
    const lib = path.join(scripts, "lib");
    fs.mkdirSync(lib);
    for (const name of ["assert.sh", "volume.sh"]) {
        fs.copyFileSync(path.join(integration, "lib", name), path.join(lib, name));
    }
    fs.writeFileSync(path.join(lib, "fixtures.sh"), "require_tools() { :; }\nsolid_svg() { :; }\nvips() { :; }\n");
    const unavailable = run([], {});
    expectNativeGateRefusal(unavailable, /Could not attach the required APFS cross-volume publication volume/u);
    assert.match(unavailable.stderr, /create -size 40m -fs APFS/u);
    assert.doesNotMatch(unavailable.stdout, /macOS volume integration passed/u);
});

test("native qualification keeps proof on request and treats failed or stale run directories separately", {
    skip: process.platform === "win32"
}, () => {
    const { readV8Coverage } = require("../../coverage.mjs");
    using fixture = fs.mkdtempDisposableSync(path.join(tmpdir(), "iftp-collector-retention-"));
    const collector = nativeCollectorFixture(fixture.path);
    const run = (mode, ...args) => spawnSync(process.execPath, collector.args(...args), {
        ...collector.options(mode), encoding: "utf8", timeout: 15000
    });
    const record = (name) => JSON.parse(fs.readFileSync(path.join(fixture.path, name, "coverage.json"), "utf8"));
    const raw = (name) => path.join(fixture.path, name, "v8");

    const ordinary = run("pass", "ordinary");
    assert.equal(ordinary.status, 0, ordinary.stderr);
    assert.ok(Object.keys(record("ordinary").coverage).length > 0);
    assert.equal(fs.existsSync(raw("ordinary")), false);

    const retained = run("pass", "retained", "--keep-raw");
    assert.equal(retained.status, 0, retained.stderr);
    assert.deepEqual(record("retained").coverage, record("ordinary").coverage);
    assert.ok(readV8Coverage(raw("retained"), fixture.path, () => true, record("retained").run).size > 0);
    assert.throws(() => readV8Coverage(raw("retained"), fixture.path, () => true, record("ordinary").run), /different qualification run/u);
    const duplicate = run("pass", "retained");
    expectNativeGateRefusal(duplicate, /EEXIST/u);

    const isolated = run("cache", "isolated");
    assert.equal(isolated.status, 0, isolated.stderr);

    expectNativeGateRefusal(run("fail", "failed"), /Native suite macos-suite.sh failed: 7/u);
    assert.ok(fs.readdirSync(raw("failed")).some((file) => file.endsWith(".proof.json")));
    assert.equal(fs.existsSync(path.join(fixture.path, "failed", "coverage.json")), false);

    fs.writeFileSync(path.join(fixture.path, ".node-version"), "0.0.0\n");
    expectNativeGateRefusal(run("pass", "wrong-pin"), /Native qualification requires Node 0\.0\.0/u);
    assert.equal(fs.existsSync(path.join(fixture.path, "wrong-pin")), false);
});

async function readStagePids(folder, collector) {
    const ready = path.join(folder, "ready");
    const deadline = Date.now() + 10000;
    while (!fs.existsSync(ready) && collector.exitCode === null && Date.now() < deadline) { await delay(25); }
    assert.ok(fs.existsSync(ready), "The native fixture did not start its stage and child.");
    const pids = fs.readFileSync(ready, "utf8").trim().split(/\s+/u).map(Number);
    assert.equal(pids.length, 2);
    return pids;
}

function cleanupStage(collector, pids) {
    if (collector.exitCode === null && collector.signalCode === null) { collector.kill("SIGKILL"); }
    for (const pid of pids.reverse()) {
        try { process.kill(pid, "SIGTERM"); }
        catch (error) { if (error.code !== "ESRCH") { throw error; } }
    }
}

test("SIGTERM settles a native suite's stage and ordinary child without publishing an official record", {
    skip: process.platform === "win32",
    timeout: 30000
}, async () => {
    using fixture = fs.mkdtempDisposableSync(path.join(tmpdir(), "iftp-collector-interrupt-"));
    const collector = nativeCollectorFixture(fixture.path);
    const child = spawn(process.execPath, collector.args("interrupted"), {
        ...collector.options("wait"), stdio: ["ignore", "ignore", "pipe"]
    });
    const exited = once(child, "exit");
    const closed = once(child, "close");
    let stderr = "";
    child.stderr.setEncoding("utf8").on("data", (chunk) => { stderr += chunk; });
    let seen = [];
    try {
        seen = await readStagePids(fixture.path, child);
        child.kill("SIGTERM");
        const [status] = await exited;
        for (const pid of seen) { assert.throws(() => process.kill(pid, 0), { code: "ESRCH" }); }
        await closed;
        assert.equal(status, 1, stderr);
        assert.match(stderr, /Native qualification interrupted by SIGTERM/u);
        const output = path.join(fixture.path, "interrupted");
        assert.ok(fs.readdirSync(path.join(output, "v8")).some((file) => file.endsWith(".proof.json")));
        assert.equal(fs.existsSync(path.join(output, "coverage.json")), false);
    } finally {
        cleanupStage(child, seen);
        await closed;
    }
});
