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
