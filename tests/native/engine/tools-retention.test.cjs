"use strict";
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const { checkTools } = require("../../../src/engine/tools.js");
const { commandSession } = require("../../../src/engine/processes.js");

test("a successful native setup command must produce its thumbnail", async (context) => {
    using scratch = fs.mkdtempDisposableSync(path.join(os.tmpdir(), "iftp-setup-"));
    context.mock.method(os, "tmpdir", () => scratch.path);
    const commands = commandSession();
    try {
        await assert.rejects(checkTools({ ...commands, request(argv) {
            return commands.request(argv[1] === "thumbnail" ? [process.execPath, "-e", ""] : argv);
        } }, undefined, "conversion"), ({ issues }) => issues[0].code === "tool-unusable" &&
            issues[0].params.name === "vips" && issues[0].diagnostic.status === 0);
        assert.deepEqual(fs.readdirSync(scratch.path), []);
    } finally { commands.close(); }
});

test("an uncertain native setup writer retains only its own sample directory", async (context) => {
    using scratch = fs.mkdtempDisposableSync(path.join(os.tmpdir(), "iftp-setup-"));
    context.mock.method(os, "tmpdir", () => scratch.path);
    const commands = commandSession();
    const script = `
        require("node:fs").writeFileSync(process.argv[1], "partial output");
        process.stdout.write(Buffer.alloc(10 * 1024 * 1024));
        setInterval(() => {}, 1000);
    `;
    try {
        const qualified = checkTools({ ...commands, request(argv) {
            return commands.request(argv[1] === "thumbnail" ? [process.execPath, "-e", script, argv[3]] : argv);
        } }, undefined, "conversion");
        await assert.rejects(qualified, ({ issues }) => issues[0].code === "tool-unusable" &&
            issues[0].params.name === "vips" && /output limit/u.test(issues[0].diagnostic.message));
        const retained = fs.readdirSync(scratch.path);
        assert.equal(retained.length, 1, "The read-only vipsheader sample must be cleaned.");
        const directory = path.join(scratch.path, retained[0]);
        assert.deepEqual(fs.readdirSync(directory).sort(), ["output.png", "test é.png"]);
        assert.equal(fs.readFileSync(path.join(directory, "output.png"), "utf8"), "partial output");
    } finally { commands.close(); }
});

test("a missing directory for the capability sample identifies its environment variable", async (context) => {
    using scratch = fs.mkdtempDisposableSync(path.join(os.tmpdir(), "iftp-setup-"));
    const variable = process.platform === "win32" ? "TEMP" : "TMPDIR";
    const previous = process.env[variable];
    const missing = path.join(scratch.path, "absent");
    process.env[variable] = missing;
    context.after(() => {
        if (previous === undefined) { delete process.env[variable]; }
        else { process.env[variable] = previous; }
    });
    const commands = { checkpoint: () => undefined, request([, verb]) {
        return { status: 0, stdout: verb === "version" ? "version: 0.16.4" : "vips-8.16.1" };
    } };
    await assert.rejects(checkTools(commands, undefined, "conversion"), ({ issues: [issue] }) => {
        assert.equal(issue.code, "setup-directory");
        assert.deepEqual(issue.params, { variable, path: missing, filesystem: "missing" });
        assert.equal(issue.diagnostic.code, "ENOENT");
        return true;
    });
    assert.deepEqual(fs.readdirSync(scratch.path), []);
});

test("the setup error can name a system temporary directory when the environment defers to it", async (context) => {
    using scratch = fs.mkdtempDisposableSync(path.join(os.tmpdir(), "iftp-setup-"));
    const missing = path.join(scratch.path, "absent");
    const variables = process.platform === "win32" ? ["TEMP", "TMP"] : ["TMPDIR", "TMP", "TEMP"];
    const previous = Object.fromEntries(variables.filter((name) => Object.hasOwn(process.env, name)).map((name) => [name, process.env[name]]));
    for (const name of variables) { delete process.env[name]; }
    context.after(() => Object.assign(process.env, previous));
    context.mock.method(os, "tmpdir", () => missing);
    const commands = { checkpoint: () => undefined, request([, verb]) {
        return { status: 0, stdout: verb === "version" ? "version: 0.16.4" : "vips-8.16.1" };
    } };
    await assert.rejects(checkTools(commands, undefined, "conversion"), ({ issues: [issue] }) =>
        issue.code === "setup-directory" && issue.params.variable === variables[0] &&
        issue.params.path === missing && issue.params.filesystem === "missing");
});
