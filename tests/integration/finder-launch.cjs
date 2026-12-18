"use strict";

const assert = require("node:assert/strict");
const { execFile } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { setTimeout: sleep } = require("node:timers/promises");

const osascript = "/usr/bin/osascript";
const artifactPath = process.env.IFTP_TEST_FINDER ?? path.resolve(__dirname, "../../dist/Image-Files-to-PDF.jxa");
const selection = [
    "/synthetic/A quote \" and apostrophe '.png",
    "/synthetic/Mixed 語 🙂.png",
    "/synthetic/`command` $(never-run)\\ newline\n\u2028\u2029.png"
];

async function waitFor(check, description) {
    const deadline = Date.now() + 7000;
    while (!check()) {
        assert.ok(Date.now() < deadline, description);
        await sleep(20);
    }
}

function isRunning(pid) {
    try { return process.kill(pid, 0); }
    catch (error) {
        if (error.code !== "ESRCH") { throw error; }
        return false;
    }
}

function workerSource(files, acknowledgement) {
    return `
        const files = ${JSON.stringify(files)};
        function write(path, value) {
            if (!$(JSON.stringify(value)).writeToFileAtomicallyEncodingError(path, true, $.NSUTF8StringEncoding, null)) {
                throw new Error("Cannot write Finder handoff observation.");
            }
        }
        function wait(path) {
            const manager = $.NSFileManager.defaultManager;
            const deadline = Number($.NSProcessInfo.processInfo.systemUptime) + 15;
            while (!manager.fileExistsAtPath(path)) {
                if (Number($.NSProcessInfo.processInfo.systemUptime) > deadline) {
                    throw new Error("Finder handoff observation was never released.");
                }
                delay(0.02);
            }
        }
        function run() {
            ObjC.import("Foundation");
            write(files.observed, {
                pid: Number($.NSProcessInfo.processInfo.processIdentifier),
                inputs: globalThis.iftpFinderInputs
            });
            wait(files.acknowledge);
            const output = $.NSFileHandle.fileHandleWithStandardOutput;
            output.writeData($(${JSON.stringify(acknowledgement)}).dataUsingEncoding($.NSUTF8StringEncoding));
            output.closeFile;
            wait(files.finish);
            write(files.finished, true);
        }
    `;
}

function runLauncher(file) {
    let returned = false;
    const options = { timeout: 15000, env: { ...process.env, TMPDIR: path.dirname(file) } };
    const result = new Promise((resolve) => {
        execFile(osascript, ["-l", "JavaScript", file, ...selection], options, (error, stdout, stderr) => {
            returned = true;
            resolve({ error, stdout, stderr });
        });
    });
    return { result, returned: () => returned };
}

function fixtureLauncher(folder, release, ui, acknowledgement) {
    const files = Object.fromEntries(["observed", "acknowledge", "finish", "finished"]
        .map((key) => [key, path.join(folder, `${key}-${acknowledgement}`)]));
    const substitute = JSON.stringify(workerSource(files, acknowledgement));
    const patched = `${release.slice(0, ui.start)}${substitute}${release.slice(ui.end)}`;
    // osascript provides a plain argv array. Use the same nested selection and
    // metadata shape here that the production entry receives from Shortcuts.
    const entry = `function run(input) { return ImageFilesToPDF.run([[input.slice(0, 1)], input.slice(1), {}], {}); }\n`;
    const file = path.join(folder, `launch-${acknowledgement}.jxa`);
    fs.writeFileSync(file, `${patched}\n${entry}`);
    return { ...files, file };
}

async function verifyLaunch(files, valid) {
    const launcher = runLauncher(files.file);
    try {
        await waitFor(() => fs.existsSync(files.observed) || launcher.returned(), "Worker did not start.");
        if (launcher.returned()) { assert.fail((await launcher.result).stderr); }
        const { inputs, pid } = JSON.parse(fs.readFileSync(files.observed, "utf8"));
        assert.deepEqual(inputs, selection);
        fs.writeFileSync(files.acknowledge, "");
        const { error, stdout, stderr } = await launcher.result;
        assert.equal(stdout, "", "The launcher returned something to its caller.");
        if (valid) {
            assert.ifError(error);
            assert.ok(isRunning(pid), "The launcher waited for Finder work to finish.");
            assert.ok(!fs.existsSync(files.finished));
            fs.writeFileSync(files.finish, "");
            await waitFor(() => fs.existsSync(files.finished), "The detached worker never resumed.");
        } else {
            assert.notEqual(error?.code, undefined, "A malformed acknowledgement did not fail.");
            assert.match(stderr, /The Finder interface did not acknowledge startup\./u);
            await waitFor(() => !isRunning(pid), "The launcher left the rejected worker running.");
            assert.ok(!fs.existsSync(files.finished), "The rejected worker reached the work marker.");
        }
        await waitFor(() => !isRunning(pid), "The Finder worker did not exit.");
        assert.ok(!fs.readdirSync(path.dirname(files.file)).some((name) => name.startsWith("iftp-ui-")),
            "The launcher left its private startup script or directory behind.");
    } finally {
        fs.writeFileSync(files.acknowledge, "");
        fs.writeFileSync(files.finish, "");
        await launcher.result;
    }
}

async function main() {
    const { embeddedFinderUIIn } = await import("../../tools/embedded-engine.mjs");
    const release = fs.readFileSync(artifactPath, "utf8");
    const ui = embeddedFinderUIIn(release, 2022);
    assert.ok(ui, "The Finder distribution did not contain the worker.");
    using work = fs.mkdtempDisposableSync(path.join(fs.realpathSync(os.tmpdir()), "iftp-finder-launch-"));
    await verifyLaunch(fixtureLauncher(work.path, release, ui, "R"), true);
    await verifyLaunch(fixtureLauncher(work.path, release, ui, "X"), false);
    console.log("The Finder launcher completed a detached handoff and terminated a worker that did not acknowledge startup.");
}

main().catch((error) => { console.error(error); process.exitCode = 1; });
