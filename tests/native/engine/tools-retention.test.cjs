"use strict";
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const { checkTools, probeCicp } = require("../../../src/engine/tools.js");
const { firstDirectoryProblem, setupEnvironmentError } = require("../../../src/engine/directory-components.js");
const { commandSession } = require("../../../src/engine/processes.js");
const { crc32 } = require("node:zlib");
const { Buffer } = require("node:buffer");
const { pngFixtures, pngWithHeaderFields, pngWithExtraChunk } = require("../../integration/lib/png-fixtures.cjs");
const { fixture } = require("../../integration/lib/workspace-fixture.cjs");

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
    } finally { await commands.close(); }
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
    } finally { await commands.close(); }
});

test("doctor checks decoded PNG cICP on request after qualifying the tools", (context) => {
    const { root, run } = fixture(context);
    const scratch = path.join(root, "scratch");
    fs.mkdirSync(scratch);
    const variables = { TEMP: scratch, TMP: scratch, TMPDIR: scratch };
    function doctor(flags, expected, overrides = {}) {
        const result = run(["--json", ...flags], { operation: "doctor", variables: { ...variables, ...overrides } });
        assert.equal(result.status, expected, result.stderr + result.stdout);
        assert.equal(result.stderr, "");
        assert.deepEqual(fs.readdirSync(scratch), []);
        return JSON.parse(result.stdout).checks.find(({ id }) => id === "cicp");
    }
    assert.equal(doctor([], 0), undefined);
    assert.deepEqual(doctor(["--cicp"], 0), { id: "cicp", status: "passed", remedy: "", scratchRetained: false });
    const { status, scratchRetained } = doctor(["--cicp"], 1, {
        IMAGE_FILES_TO_PDF_VIPS: path.join(root, "missing.exe")
    });
    assert.deepEqual({ status, scratchRetained }, { status: "unconfirmed", scratchRetained: false });
});

test("the native cICP probe refuses missing metadata, a different decoded declaration and invalid conversion output", async (context) => {
    using scratch = fs.mkdtempDisposableSync(path.join(os.tmpdir(), "iftp-cicp-"));
    const probes = path.join(scratch.path, "probes");
    fs.mkdirSync(probes);
    context.mock.method(os, "tmpdir", () => probes);
    const untagged = path.join(scratch.path, "untagged.png");
    const displayP3 = path.join(scratch.path, "display-p3.png");
    fs.writeFileSync(untagged, pngFixtures().still);
    fs.writeFileSync(displayP3, pngWithExtraChunk("cICP", Buffer.from([12, 13, 0, 1])));
    const commands = commandSession();
    try {
        const tools = await checkTools(commands, undefined, "conversion");
        const expected = { status: "failed", scratchRetained: false };
        for (const [input, headerStatus] of [[untagged, 1], [displayP3, 0]]) {
            const result = await probeCicp({ async request(argv, options) {
                assert.equal(argv[1], "-f", "The conversion must not start after an unacceptable header.");
                assert.equal(argv[2], "cicp-colour-primaries");
                const header = await commands.request([...argv.slice(0, -1), input], options);
                assert.equal(header.status, headerStatus, header.stderr);
                if (headerStatus === 0) { assert.deepEqual(header.stdout.trim().split(/\r?\n/u), ["12", "13", "0", "1"]); }
                return header;
            } }, tools);
            assert.deepEqual(result, expected);
            assert.deepEqual(fs.readdirSync(probes), []);
        }

        for (const failure of ["blocked-output", "missing-output", "integer-output"]) {
            let settled = null;
            const result = await probeCicp({ async request(argv, options) {
                if (argv[1] !== "CICP2scRGB") { return commands.request(argv, options); }
                const [vips, , input, output] = argv;
                if (failure === "blocked-output") { fs.mkdirSync(output); }
                settled = await commands.request(failure === "integer-output" ? [vips, "copy", input, output] : argv, options);
                if (failure === "missing-output") { fs.unlinkSync(output); }
                return settled;
            } }, tools);
            assert.equal(settled?.status, failure === "blocked-output" ? 1 : 0, settled?.stderr);
            assert.equal(settled.settlement, "settled");
            assert.deepEqual(result, expected, failure);
            assert.deepEqual(fs.readdirSync(probes), []);
        }
    } finally { await commands.close(); }
});

test("an uncertain cICP conversion retains the probe without checking the partial output", async (context) => {
    using scratch = fs.mkdtempDisposableSync(path.join(os.tmpdir(), "iftp-cicp-"));
    context.mock.method(os, "tmpdir", () => scratch.path);
    const commands = commandSession();
    const writer = `
        require("node:fs").writeFileSync(process.argv[1], "partial native image");
        process.stdout.write(Buffer.alloc(10 * 1024 * 1024));
        setInterval(() => {}, 1000);
    `;
    try {
        const tools = await checkTools(commands, undefined, "conversion");
        const result = await probeCicp({ async request(argv, options) {
            if (argv[1] !== "CICP2scRGB") {
                assert.equal(argv[2], "cicp-colour-primaries", "The partial output must not be inspected.");
                return commands.request(argv, options);
            }
            const converted = await commands.request([process.execPath, "-e", writer, argv[3]], options);
            assert.equal(converted.settlement, "uncertain");
            assert.match(converted.error, /output limit/u);
            return converted;
        } }, tools);
        assert.deepEqual(result, { status: "unconfirmed", scratchRetained: true });
        const retained = fs.readdirSync(scratch.path);
        assert.equal(retained.length, 1);
        const directory = path.join(scratch.path, retained[0]);
        assert.deepEqual(fs.readdirSync(directory).sort(), ["output.png.v", "test é.png"]);
        assert.equal(fs.readFileSync(path.join(directory, "output.png.v"), "utf8"), "partial native image");
    } finally { await commands.close(); }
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

test("setup diagnostics use component evidence without replacing the initial failure", (context) => {
    using scratch = fs.mkdtempDisposableSync(path.join(os.tmpdir(), "iftp-setup-"));
    const area = fs.realpathSync.native(scratch.path);
    const windows = process.platform === "win32";
    const { root } = path.parse(area);
    const nativeRoot = windows ? root.replaceAll("\\", "/") : root;
    const missing = Object.assign(new Error("Original setup failure."), { code: "ENOENT" });
    const notDirectory = Object.assign(new Error("Original setup failure."), { code: "ENOTDIR" });
    const denied = Object.assign(new Error("Cannot inspect the component."), { code: "EACCES" });
    const absent = path.join(area, "absent", "nested");
    const variable = windows ? "TEMP" : "TMPDIR";
    const check = (error, value, filesystem, component) => {
        const failure = setupEnvironmentError(error, variable, value);
        assert.equal(failure.cause, error);
        const [issue] = failure.issues;
        assert.deepEqual(issue.params, { variable, path: component, filesystem });
        assert.deepEqual(issue.diagnostic, { code: error.code, message: error.message });
    };

    assert.equal(firstDirectoryProblem(nativeRoot), null);
    check(missing, area, "missing", area);
    check(notDirectory, area, "not-a-folder", area);
    check(notDirectory, absent, "not-a-folder", absent);

    const ordinary = path.join(area, "ordinary");
    fs.writeFileSync(ordinary, "not a directory");
    check(missing, path.join(ordinary, "nested"), "not-a-folder", ordinary);

    const { statSync } = fs;
    const rootLookup = context.mock.method(fs, "statSync", (file, ...args) => {
        if (file === nativeRoot) { throw missing; }
        return statSync(file, ...args);
    });
    check(missing, absent, "missing", root);
    rootLookup.mock.restore();

    context.mock.method(fs, "statSync", (file, ...args) => {
        if (path.normalize(file) === path.normalize(area)) { throw denied; }
        return statSync(file, ...args);
    });
    check(missing, absent, "missing", absent);
});

test("Windows distinguishes an overlong tool scratch path from a missing directory", { skip: process.platform !== "win32" }, () => {
    using scratch = fs.mkdtempDisposableSync(path.join(os.tmpdir(), "iftp-setup-"));
    const area = fs.realpathSync.native(scratch.path);
    const folder = path.join(area, "t".repeat(243 - area.length - 1));
    fs.mkdirSync(folder);
    for (const [directory, expected] of [[folder, "name-too-long"], [`${folder}x`, "missing"]]) {
        const error = Object.assign(new Error("Native directory not found."), {
            code: "ENOENT", syscall: "mkdtemp", path: path.join(directory, "iftp-check-XXXXXX")
        });
        const [issue] = setupEnvironmentError(error, "TEMP", directory).issues;
        assert.deepEqual(issue.params, { variable: "TEMP", path: directory, filesystem: expected });
        assert.deepEqual(issue.diagnostic, { code: error.code, message: error.message });
    }
});

test("Finder discovers tools through path fragments without using shell overrides", { skip: process.platform === "win32" }, async (context) => {
    using scratch = fs.mkdtempDisposableSync(path.join(os.tmpdir(), "iftp-setup-"));
    const area = fs.realpathSync.native(scratch.path);
    const executable = path.join(area, "vipsheader");
    const fragment = path.join(area, "test-paths");
    fs.symlinkSync(process.execPath, executable);
    fs.writeFileSync(fragment, `${area}\n`);
    const name = "IMAGE_FILES_TO_PDF_VIPSHEADER";
    const saved = process.env[name];
    process.env[name] = "relative-vipsheader";
    context.after(() => { if (saved === undefined) { delete process.env[name]; } else { process.env[name] = saved; } });
    const { lstatSync, readFileSync, readdirSync } = fs;
    const configuration = (file) => file === "/etc/paths.d/test-paths" ? fragment : file;
    context.mock.method(fs, "lstatSync", (file, ...args) => lstatSync(configuration(file), ...args));
    context.mock.method(fs, "readFileSync", (file, ...args) => readFileSync(configuration(file), ...args));
    context.mock.method(fs, "readdirSync", (file, ...args) => file === "/etc/paths.d" ? ["test-paths"] : readdirSync(file, ...args));
    const commands = {
        checkpoint: () => undefined,
        request([file, action]) {
            assert.equal(file, executable);
            return { status: 0, stdout: action === "--version" ? "vips-8.19.0" : "1" };
        }
    };
    assert.deepEqual(await checkTools(commands, {}, "inspection"), { vipsheader: executable });
});
