"use strict";
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const { execFileSync, spawnSync } = require("node:child_process");
const { setTimeout: wait } = require("node:timers/promises");
const root = path.resolve(__dirname, "../..");
const { build } = require("esbuild");
const { shellLiteral } = require("./lib/shell-literal.cjs");
function makeFixture(folder) {
    const home = path.join(folder, "home");
    const entry = path.join(folder, "probe.jxa");
    const node = path.join(folder, "node-probe");
    const pidFile = path.join(folder, "engine.pid");
    const childrenFile = path.join(folder, "children");
    const marker = path.join(folder, "killed");
    const vips = path.join(folder, "vips-probe");
    const running = path.join(folder, "running");
    const crash = path.join(folder, "crash-engine.cjs");
    const realVips = execFileSync("/usr/bin/which", ["vips"], { encoding: "utf8" }).trim();
    // Keep the synthetic decoder in flight until the test kills its engine.
    // A fixed delay can let conversion finish before the client polls again.
    fs.writeFileSync(vips, `#!/bin/sh
case "$2" in
    */input-0)
        /usr/bin/touch ${shellLiteral(running)}
        engine=$(/bin/cat ${shellLiteral(pidFile)})
        attempt=0
        while [ "$attempt" -lt 200 ]; do
            case "$(/bin/ps -o stat= -p "$engine" 2>/dev/null)" in
                ""|*Z*) exit 1 ;;
            esac
            attempt=$((attempt + 1))
            /bin/sleep 0.1
        done
        exit 1
        ;;
esac
exec ${shellLiteral(realVips)} "$@"
`, { mode: 0o700 });
    const image = path.join(folder, "image.png");
    const refused = path.join(folder, "refused.txt");
    fs.mkdirSync(home);
    fs.writeFileSync(refused, "refused");
    execFileSync("vips", ["black", image, "64", "48", "--bands", "3"]);
    fs.writeFileSync(crash, `
const fs = require("node:fs");
fs.writeFileSync(process.env.IFTP_PID_FILE, String(process.pid));
process.stderr.write("Diagnostic from killed engine\\n");
setInterval(() => {
    if (fs.existsSync(process.env.IFTP_CRASH_REQUEST)) { process.kill(process.pid, "SIGKILL"); }
}, 10).unref();
`);
    fs.writeFileSync(node, '#!/bin/sh\nif [ "$#" = 2 ] && [ "$2" = --serve ]; then exec "$IFTP_ACTUAL_NODE" --require "$IFTP_CRASH_PRELOAD" "$@"; fi\nexec "$IFTP_ACTUAL_NODE" "$@"\n', { mode: 0o700 });
    return { home, entry, node, pidFile, childrenFile, marker, crash, vips, running, image, refused };
}

async function buildHarness(entry, bundle) {
    await build({
        stdin: { resolveDir: root, contents: `
            const { runQuickAction } = require("./src/finder/quick-action/main.js");
            const { engineSession } = require("./src/finder/quick-action/engine-client.js");
            const { DEFAULT_SETTINGS } = require("./src/core/settings.js");
            const bundle = ${JSON.stringify(bundle)};
            function run([mode, node, home, image, refused, pidFile, childrenFile, marker, running, expected, vips]) {
                ObjC.import("Foundation");
                ObjC.bindFunction("kill", ["int", ["int", "int"]]);
                ObjC.bindFunction("signal", ["long", ["int", "long"]]);
                const original = $.signal(13, Number(expected));
                const app = Application.currentApplication();
                app.includeStandardAdditions = true;
                const quote = (value) => "'" + value.replace(/'/gu, "'\\\\''") + "'";
                let killed = false, pending = false, receipt = null;
                function killEngine() {
                    const pid = Number(app.doShellScript("/bin/cat " + quote(pidFile)));
                    if (!Number.isInteger(pid) || pid <= 1) throw new Error("bad PID");
                    app.doShellScript("/bin/ps -axo pid=,ppid= | /usr/bin/awk '$2 == " + pid + " { print $1 }' > " + quote(childrenFile));
                    app.doShellScript("/usr/bin/touch " + quote(marker));
                    for (let attempt = 0; attempt < 100 && $.kill(pid, 0) === 0; attempt += 1) {
                        $.NSRunLoop.currentRunLoop.runUntilDate($.NSDate.dateWithTimeIntervalSinceNow(0.01));
                    }
                    killed = true;
                }
                const progress = { diagnostics: [], close() {}, pause() {},
                    progress(event) { if (mode === "progress" && event.type === "progress" && event.phase === "progressPreparing") pending = true; },
                    stopped() { if (pending && !killed && $.NSFileManager.defaultManager.fileExistsAtPath(running)) { killEngine(); return true; } return false; } };
                runQuickAction([image, refused], {
                    application: () => app, openProgress: () => progress,
                    review() { if (mode === "review") killEngine(); },
                    settings() { return DEFAULT_SETTINGS; },
                    runEngine(items, hooks) { return engineSession(bundle, items, { ...hooks, preview: (plan, issues) => issues.length === 0 },
                        { chosen: { node, vips }, temporaryDirectory: home }); },
                    result(app, outcome) { receipt = outcome; }
                });
                const restored = $.signal(13, original);
                return JSON.stringify({ killed, receipt, restored: Number(restored) });
            }
            module.exports = { run };
        ` },
        bundle: true, platform: "neutral", format: "iife", globalName: "FinderPipeProbe",
        outfile: entry, footer: { js: "function run(input) { return FinderPipeProbe.run(input); }" }
    });
}

async function verifyChildren(pidFile, childrenFile) {
    const enginePid = Number(fs.readFileSync(pidFile, "utf8"));
    const children = fs.readFileSync(childrenFile, "utf8").trim().split(/\s+/u).filter(Boolean).map(Number);
    const otherCommands = () => children.map((pid) => spawnSync("/bin/ps", ["-p", String(pid), "-o", "comm="], { encoding: "utf8" }).stdout.trim()).filter(Boolean);
    const initialSurvivors = otherCommands().map((value) => path.basename(value));
    assert.ok(!initialSurvivors.some((value) => /(?:node|osascript)$/u.test(value)), JSON.stringify(initialSurvivors));
    assert.equal(spawnSync("/bin/ps", ["-p", String(enginePid)]).status, 1);
    for (let check = 0; check < 20 && otherCommands().length; check += 1) { await wait(100); }
    assert.deepEqual(otherCommands(), []);
    return otherCommands().length;
}

async function runScenario(fixture, mode, expected) {
    const { entry, node, home, image, refused, pidFile, childrenFile, marker, crash, running, vips } = fixture;
    for (const file of [pidFile, childrenFile]) { fs.rmSync(file, { force: true }); }
    const result = spawnSync("/usr/bin/osascript", ["-l", "JavaScript", entry, mode, node, home, image, refused, pidFile, childrenFile, marker, running, String(expected), vips], {
        encoding: "utf8", timeout: 30000,
        env: { ...process.env, HOME: home, IFTP_PID_FILE: pidFile, IFTP_ACTUAL_NODE: process.execPath,
            IFTP_CRASH_PRELOAD: crash, IFTP_CRASH_REQUEST: marker }
    });
    assert.ok(fs.existsSync(marker), `kill was not reached for ${mode}: ${JSON.stringify(result)}`);
    fs.unlinkSync(marker);
    if (fs.existsSync(running)) { fs.unlinkSync(running); }
    const remainingChildren = await verifyChildren(pidFile, childrenFile);
    assert.equal(result.status, 0, result.stderr);
    const { killed, receipt, restored } = JSON.parse(result.stdout);
    assert.equal(killed, true);
    assert.equal(restored, expected);
    assert.match(receipt.issues.at(-1).message, /did not complete the session/u);
    assert.equal(receipt.issues.at(-1).diagnostic.status, 9);
    assert.ok(!fs.existsSync(path.join(path.dirname(image), "image.pdf")), "The interrupted fixture published a PDF.");
    assert.match(receipt.issues.at(-1).diagnostic.message, /Diagnostic from killed engine/u);
    assert.deepEqual(fs.readdirSync(home).filter((name) => name.startsWith("iftp-engine-")), [],
        "A terminated engine cannot keep its invocation file in use.");
    process.stdout.write(`${JSON.stringify({ mode, initialDisposition: expected, restored, hostExit: result.status, engineStatus: receipt.issues.at(-1).diagnostic.status, remainingChildren })}\n`);
}

function verifySourcePairing(identity) {
    assert.match(identity, /^finder-wire\/2\/[\da-f]{64}$/u);
    const entry = JSON.stringify(path.join(root, "src/serve/entry.js"));
    for (const [definition, expected] of [["", "source"], [`globalThis.iftpWireIdentity = ${JSON.stringify(identity)};`, identity]]) {
        const run = spawnSync(process.execPath, ["-e", `${definition}require(${entry});`, "--", "--serve"],
            { input: "", encoding: "utf8", timeout: 15000 });
        assert.ifError(run.error);
        assert.equal(run.status, 1, run.stderr);
        assert.match(run.stderr, /did not complete the session/u);
        assert.deepEqual(JSON.parse(run.stdout), {
            type: "hello", version: require("../../src/core/product.js").VERSION, runtime: process.versions.node, identity: expected
        });
    }
}

async function main() {
    const args = process.argv.slice(2);
    assert.ok(args.length === 0 || (args.length === 1 && args[0] === "--source-pairing-only"),
        "Usage: finder-pipe.cjs [--source-pairing-only]");
    const { embeddedEngineIn } = await import("../../tools/embedded-engine.mjs");
    const bundle = embeddedEngineIn(fs.readFileSync(process.env.IFTP_TEST_FINDER ?? path.join(root, "dist/Image-Files-to-PDF.jxa"), "utf8"), 2022);
    verifySourcePairing(bundle.identity);
    if (args.length !== 0) { return; }
    using probe = fs.mkdtempDisposableSync(path.join(os.tmpdir(), "iftp-finder-pipe-"));
    const fixture = makeFixture(probe.path);
    await buildHarness(fixture.entry, bundle);
    for (const [mode, expected] of [["review", 0], ["progress", 0], ["review", 1], ["progress", 1]]) {
        await runScenario(fixture, mode, expected);
    }
}

main().catch((error) => { process.stderr.write(`${error.stack}\n`); process.exitCode = 1; });
