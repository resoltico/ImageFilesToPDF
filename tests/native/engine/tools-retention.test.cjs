"use strict";
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const { checkTools } = require("../../../src/engine/tools.js");
const { commandSession } = require("../../../src/engine/processes.js");
const { crc32 } = require("node:zlib");
const { Buffer } = require("node:buffer");
const { pngWithHeaderFields, pngWithExtraChunk } = require("../../integration/lib/png-fixtures.cjs");

test("a successful native setup command must produce a bounded, complete one-pixel PNG", async (context) => {
    using scratch = fs.mkdtempDisposableSync(path.join(os.tmpdir(), "iftp-setup-"));
    context.mock.method(os, "tmpdir", () => scratch.path);
    const commands = commandSession();
    try {
        assert.ok((await checkTools(commands, undefined, "conversion")).vips);
        assert.deepEqual(fs.readdirSync(scratch.path), []);
        const outputs = {
            missing: () => undefined,
            directory(input, output) { fs.mkdirSync(output); },
            empty(input, output) { fs.writeFileSync(output, ""); },
            text(input, output) { fs.writeFileSync(output, "not a PNG"); },
            truncated(input, output) { fs.writeFileSync(output, fs.readFileSync(input).subarray(0, -1)); },
            invalidHeader(input, output) { fs.writeFileSync(output, pngWithHeaderFields([8, 2, 1, 0, 0])); },
            missingPalette(input, output) { fs.writeFileSync(output, pngWithHeaderFields([8, 3, 0, 0, 0], { includePalette: false })); },
            unknownCriticalChunk(input, output) { fs.writeFileSync(output, pngWithExtraChunk("ABCD")); },
            wrongSize(input, output) {
                const png = fs.readFileSync(input);
                png.writeUInt32BE(2, 16);
                png.writeUInt32BE(crc32(png.subarray(12, 29)), 29);
                fs.writeFileSync(output, png);
            },
            oversized(input, output) {
                const png = fs.readFileSync(input);
                const text = Buffer.alloc(1024 * 1024 + 12);
                text.writeUInt32BE(text.length - 12);
                text.write("tEXtComment", 4);
                text.writeUInt32BE(crc32(text.subarray(4, -4)), text.length - 4);
                fs.writeFileSync(output, Buffer.concat([png.subarray(0, 33), text, png.subarray(33)]));
            },
            valid(input, output) { fs.copyFileSync(input, output); }
        };
        if (process.platform !== "win32") { outputs.link = (input, output) => fs.symlinkSync(input, output); }
        for (const [name, produce] of Object.entries(outputs)) {
            const qualified = checkTools({ ...commands, request(argv, options) {
                if (argv[1] !== "thumbnail") { return commands.request(argv, options); }
                assert.equal(path.basename(argv[2]), "test é.png");
                produce(argv[2], argv[3]);
                return commands.request([process.execPath, "-e", ""], options);
            } }, undefined, "conversion");
            if (name === "valid") { assert.ok((await qualified).vips); }
            else {
                await assert.rejects(qualified, ({ issues: [issue] }) => issue.code === "tool-unusable" &&
                    issue.params.name === "vips" && issue.params.cause === "unrecognized-output" && issue.diagnostic.status === 0, name);
            }
            assert.deepEqual(fs.readdirSync(scratch.path), [], name);
        }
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
        return { status: 0, stdout: verb === "version" ? "version: 0.16.4" : "vips-8.19.0" };
    } };
    for (const capability of ["inspection", "conversion"]) {
        await assert.rejects(checkTools(commands, undefined, capability), ({ issues: [issue] }) => {
            assert.equal(issue.code, "setup-directory");
            assert.deepEqual(issue.params, { variable, path: missing, filesystem: "missing" });
            assert.equal(issue.diagnostic.code, "ENOENT");
            return true;
        });
    }
    assert.deepEqual(fs.readdirSync(scratch.path), []);
});

test("failure writing the setup sample names the temporary directory and cleans the private folder", async (context) => {
    using scratch = fs.mkdtempDisposableSync(path.join(os.tmpdir(), "iftp-setup-"));
    context.mock.method(os, "tmpdir", () => scratch.path);
    const write = fs.writeFileSync;
    context.mock.method(fs, "writeFileSync", (file, ...args) => {
        if (path.basename(file) === "test é.png") { throw Object.assign(new Error("Read-only fixture."), { code: "EROFS" }); }
        return write(file, ...args);
    });
    const commands = { checkpoint: () => undefined, request: () => ({ status: 0, stdout: "vips-8.19.0" }) };
    await assert.rejects(checkTools(commands, undefined, "inspection"), ({ issues: [issue] }) =>
        issue.code === "setup-directory" && issue.params.path === scratch.path && issue.params.filesystem === "read-only");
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
        return { status: 0, stdout: verb === "version" ? "version: 0.16.4" : "vips-8.19.0" };
    } };
    await assert.rejects(checkTools(commands, undefined, "conversion"), ({ issues: [issue] }) =>
        issue.code === "setup-directory" && issue.params.variable === variables[0] &&
        issue.params.path === missing && issue.params.filesystem === "missing");
});
