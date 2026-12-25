"use strict";
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const childProcess = require("node:child_process");
const test = require("node:test");

const WINDOWS = process.platform === "win32";
const FIELDS = ["PATH", "SystemRoot", "TEMP", "TMPDIR", "LC_ALL", "TZ",
    "NODE_OPTIONS", "NODE_V8_COVERAGE", "IFTP_NATIVE_WITNESS", "IMAGE_FILES_TO_PDF_VIPS",
    "VIPS_BLOCK_UNTRUSTED", "VIPS_UNLIMITED", "VIPS_CONCURRENCY", "VIPS_DISC_THRESHOLD"];
const READ_FIELDS = `JSON.stringify(${JSON.stringify(FIELDS)}.map((name) => process.env[name] ?? null))`;

function watchHost(context, scratch) {
    const marker = path.join(scratch, "host.json");
    const probe = path.join(scratch, "observe.cjs");
    fs.writeFileSync(probe, `require("node:fs").writeFileSync(${JSON.stringify(marker)}, ${READ_FIELDS});`);
    const { spawn } = childProcess;
    context.mock.method(childProcess, "spawn", (file, args, options) => {
        if (!options.stdio.includes("ipc")) { return spawn(file, args, options); }
        assert.equal(options.env.NODE_V8_COVERAGE, undefined, "The host spawn must suppress Node's automatic coverage propagation.");
        return spawn(file, ["--require", probe, ...args], options);
    });
    return () => JSON.parse(fs.readFileSync(marker, "utf8"));
}

function setEnvironment(context, values) {
    const caseInsensitive = new Map(Object.keys(process.env).map((name) => [name.toUpperCase(), name]));
    for (const [name, value] of Object.entries(values)) {
        const originalName = WINDOWS ? caseInsensitive.get(name.toUpperCase()) ?? name : name;
        const originalValue = process.env[originalName];
        delete process.env[originalName];
        if (value !== undefined) { process.env[name] = value; }
        context.after(() => {
            delete process.env[name];
            if (originalValue !== undefined) { process.env[originalName] = originalValue; }
        });
    }
}

test("a missing Windows system root does not pass the caller's search path to the command host", { skip: !WINDOWS }, (context) => {
    setEnvironment(context, { SystemRoot: undefined, PATH: "C:\\caller-bin" });
    const { systemEnvironment } = require("../../../src/engine/command-environment.js");
    const environment = systemEnvironment();
    assert.equal(environment.PATH, "");
    assert.equal(Object.hasOwn(environment, "SystemRoot"), false);
});

test("the real command host and tool receive only their own selected environment", async (context) => {
    using scratch = fs.mkdtempDisposableSync(path.join(os.tmpdir(), "iftp-command-env-"));
    const temporary = path.join(scratch.path, "scratch é 資料");
    fs.mkdirSync(temporary);
    const searchPath = process.env.PATH ?? "";
    setEnvironment(context, {
        [WINDOWS ? "pAtH" : "PATH"]: searchPath,
        [WINDOWS ? "tEmP" : "TMPDIR"]: temporary,
        LC_ALL: "de_DE.UTF-8", TZ: "Pacific/Honolulu", NODE_OPTIONS: "--no-warnings", NODE_V8_COVERAGE: scratch.path,
        IFTP_NATIVE_WITNESS: "test marker", IMAGE_FILES_TO_PDF_VIPS: "override marker", VIPS_BLOCK_UNTRUSTED: "1",
        VIPS_UNLIMITED: "1", VIPS_CONCURRENCY: "11", VIPS_DISC_THRESHOLD: "99m"
    });
    const readHost = watchHost(context, scratch.path);
    // Load the real command adapter after installing the host-only observer.
    const { commandSession, commandOutput } = require("../../../src/engine/processes.js");
    const commands = commandSession();
    try {
        const argv = [process.execPath, "-e", `process.stdout.write(${READ_FIELDS});`];
        const readTool = async (env) => JSON.parse(commandOutput(await commands.request(argv, { env }), argv, "testing"));
        const workerSettings = { VIPS_CONCURRENCY: "2", VIPS_DISC_THRESHOLD: "32m" };
        const systemRoot = WINDOWS ? process.env.SystemRoot : null;
        const base = [systemRoot, WINDOWS ? temporary : null];
        const pinned = ["C", "UTC", null, null, null, null];
        const source = await commands.request(argv, { env: { ...workerSettings, VIPS_BLOCK_UNTRUSTED: "1",
            IFTP_NATIVE_WITNESS: "explicit marker", LC_ALL: "override marker" } });
        assert.deepEqual(readHost(), [WINDOWS ? `${systemRoot}\\System32` : null, ...base, null, ...pinned, null, null, null, null]);
        const exposed = [WINDOWS ? searchPath : null, ...base, WINDOWS ? null : temporary, ...pinned];
        assert.deepEqual(JSON.parse(commandOutput(source, argv, "testing")), [...exposed, "1", null, "2", "32m"]);
        assert.deepEqual(await readTool(workerSettings), [...exposed, null, null, "2", "32m"]);
        assert.deepEqual(await readTool(), [...exposed, null, null, null, null]);
    } finally { await commands.close(); }
});
