"use strict";

const assert = require("node:assert/strict");
const { spawn, spawnSync } = require("node:child_process");
const { once } = require("node:events");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const cli = process.env.IFTP_TEST_CLI ?? path.resolve(__dirname, "../../../dist/Image-Files-to-PDF.cjs");
const preload = path.resolve(__dirname, "../../native/faults/preload.cjs");
const image = path.resolve(__dirname, "../fixtures/source-structure/baseline.jpg");
const POSIX = process.platform !== "win32";

function fixture(context) {
    const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "iftp-workspace-lifecycle-")));
    context.after(() => fs.rmSync(root, { recursive: true, force: true }));
    const home = path.join(root, "home");
    const downloads = path.join(home, "Downloads");
    const state = path.join(home, "state");
    for (const directory of [downloads, state]) { fs.mkdirSync(directory, { recursive: true }); }
    fs.writeFileSync(path.join(state, "user-dirs.dirs"), `XDG_DOWNLOAD_DIR="${downloads}"\n`);
    const witness = path.join(root, "witness");
    const workspaceFolders = {
        darwin: path.join(home, "Library/Application Support/Image Files to PDF/Workspaces"),
        linux: path.join(state, "image-files-to-pdf/workspaces"),
        win32: path.join(state, "Image Files to PDF/Workspaces")
    };
    const workspaces = workspaceFolders[process.platform];
    const env = { ...process.env, HOME: home, XDG_STATE_HOME: state, XDG_CONFIG_HOME: state, LOCALAPPDATA: state };
    const run = (args, { cwd, fault, final, operation = "convert", variables } = {}) => {
        const child = spawnSync(process.execPath, [...(fault ? ["--require", preload] : []), cli, operation, ...args], {
            env: { ...env, IFTP_TEST_WITNESS: witness, IFTP_TEST_FAULT: fault, IFTP_TEST_FINAL: final, ...variables },
            cwd, encoding: "utf8", timeout: 60000
        });
        assert.ifError(child.error);
        return child;
    };
    async function start(args, { fault, observed, release } = {}) {
        const child = spawn(process.execPath, [...(fault ? ["--require", preload] : []), cli, "convert", ...args], {
            env: { ...env, IFTP_TEST_FAULT: fault, IFTP_TEST_WITNESS: observed, IFTP_TEST_RELEASE: release }, timeout: 60000
        });
        let stderr = "", stdout = "";
        child.stdout.setEncoding("utf8").on("data", (chunk) => { stdout += chunk; });
        child.stderr.setEncoding("utf8").on("data", (chunk) => { stderr += chunk; });
        const [status] = await once(child, "close");
        return { status, stdout, stderr };
    }
    return { root, downloads, workspaces, witness, run, start };
}

module.exports = { fixture, image, POSIX };
