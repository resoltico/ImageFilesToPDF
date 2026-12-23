"use strict";

const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const Ajv = require("ajv/dist/2020");
const { fixture } = require("../../integration/lib/workspace-fixture.cjs");
const { pngFixtures } = require("../../integration/lib/png-fixtures.cjs");
const { denyDirectoryRight } = require("../../integration/lib/windows-acl.cjs");

for (const [label, length] of [["tēmp 資料", null], ["206 ASCII units", 206], ["220 ASCII units", 220]]) {
    test(`Windows converts with TEMP containing ${label}`, { skip: process.platform !== "win32" }, (context) => {
        const { root, run } = fixture(context);
        const temp = path.join(root, length === null ? label : "t".repeat(length - root.length - 1));
        fs.mkdirSync(temp);
        const input = path.join(root, "small.png");
        const output = path.join(root, "out.pdf");
        fs.writeFileSync(input, pngFixtures().still);
        const result = run(["--output", output, input], { variables: { TEMP: temp, TMP: temp } });
        assert.deepEqual(fs.readdirSync(temp), [], "Compiler scratch must be removed after conversion.");
        assert.equal(result.status, 0, result.stdout + result.stderr);
        execFileSync("qpdf", ["--check", output], { stdio: "pipe" });
    });
}

test("Windows compiler path failure leaves TEMP empty and tells the user how to retry", { skip: process.platform !== "win32" }, (context) => {
    const { root, run } = fixture(context);
    const length = 243;
    const temp = path.join(root, "t".repeat(length - root.length - 1));
    fs.mkdirSync(temp);
    const input = path.join(root, "small.png");
    const output = path.join(root, "out.pdf");
    fs.writeFileSync(input, pngFixtures().still);
    const result = run(["--output", output, input], { variables: { TEMP: temp, TMP: temp } });
    assert.equal(result.status, 3, result.stdout + result.stderr);
    assert.match(result.stderr, /set TEMP and TMP to a shorter, writable local folder/u);
    assert.equal(fs.existsSync(output), false);
    assert.deepEqual(fs.readdirSync(temp), [], "Compiler scratch must be removed after a startup failure.");
});

test("Windows helper scratch creation can create a missing TMP directory", { skip: process.platform !== "win32" }, (context) => {
    const { root, run } = fixture(context);
    const temp = path.join(root, "short");
    const parent = path.join(root, "missing");
    const tmp = path.join(parent, "nested");
    const input = path.join(root, "small.png");
    const output = path.join(root, "out.pdf");
    fs.mkdirSync(temp);
    fs.writeFileSync(input, pngFixtures().still);
    const result = run(["--output", output, input], { variables: { TEMP: temp, TMP: tmp } });
    assert.equal(result.status, 0, result.stdout + result.stderr);
    execFileSync("qpdf", ["--check", output], { stdio: "pipe" });
    assert.deepEqual(fs.readdirSync(temp), []);
    assert.deepEqual(fs.readdirSync(parent), ["nested"]);
    assert.deepEqual(fs.readdirSync(tmp), []);
});

function assertFailedReceipt(run, { operation, request, variables, issue }) {
    const schema = run(["schema", "result"], { operation: "machine" });
    assert.equal(schema.status, 0, schema.stdout + schema.stderr);
    const validator = new Ajv({ allErrors: true }).compile(JSON.parse(schema.stdout));
    const result = run([operation, "--request", request], { operation: "machine", variables });
    assert.equal(result.status, 3, result.stdout + result.stderr);
    assert.equal(result.stderr, "");
    const receipt = JSON.parse(result.stdout);
    assert.equal(receipt.state, "setup-failed");
    const [failure] = receipt.issues;
    assert.equal(failure.code, issue);
    assert.match(failure.message, /shorter, writable local folder/u);
    assert.equal(typeof failure.diagnostic.message, "string");
    assert.equal(validator(receipt), true, JSON.stringify(validator.errors));
    if (issue === "setup-directory") { assert.equal(failure.params.filesystem, "name-too-long"); }
    else { assert.deepEqual(failure.params, {}); }
    const mutated = { ...receipt, issues: [{ ...failure, params: { ...failure.params, filesystem: "unexpected" } }] };
    assert.equal(validator(mutated), false, "The receipt schema must reject unknown filesystem reasons.");
}

function assertDirectoryRefusal({ human, machine, validate, variable, reason, component }) {
    assert.equal(human.status, 3, human.stdout + human.stderr);
    assert.equal(machine.status, 3, machine.stdout + machine.stderr);
    assert.equal(machine.stderr, "");
    const receipt = JSON.parse(machine.stdout);
    assert.equal(receipt.state, "setup-failed");
    assert.equal(validate(receipt), true, JSON.stringify(validate.errors));
    const [failure] = receipt.issues;
    assert.deepEqual({ code: failure.code, params: failure.params }, {
        code: "setup-directory", params: { variable, filesystem: reason, path: component }
    }, JSON.stringify(failure));
    assert.ok(human.stderr.includes(failure.message), human.stderr);
    const wording = { missing: /does not exist/u, "not-a-folder": /is not a directory/u,
        denied: /Permission .* was denied/u, "malformed-path": /writable local folder.*double quotes/u,
        "device-namespace": /namespace prefix/u, "alternate-stream": /alternate data stream/u,
        "trailing-dot-or-space": /ending in a dot or space/u };
    assert.match(failure.message, wording[reason]);
    if (["malformed-path", "device-namespace", "alternate-stream", "trailing-dot-or-space"].includes(reason)) {
        assert.equal(failure.diagnostic, undefined);
        return null;
    }
    assert.ok(failure.diagnostic.message);
    return failure.diagnostic.code;
}

function requestFixture(context) {
    const { root, run } = fixture(context);
    const short = path.join(root, "short");
    const input = path.join(root, "small.png");
    const output = path.join(root, "out.pdf");
    const request = path.join(root, "request.json");
    fs.mkdirSync(short);
    fs.writeFileSync(input, pngFixtures().still);
    fs.writeFileSync(request, JSON.stringify({ schemaVersion: 3, contract: "image-files-to-pdf/request/destination",
        inputs: [input], destination: { kind: "file", path: output } }));
    return { root, run, short, input, output, request };
}

function resultValidator(run) {
    const schema = run(["schema", "result"], { operation: "machine" });
    assert.equal(schema.status, 0, schema.stderr);
    return new Ajv({ allErrors: true }).compile(JSON.parse(schema.stdout));
}

for (const operation of ["plan", "convert"]) {
    test(`Windows ${operation} refuses trailing-dot TEMP without leaking probe directories`, { skip: process.platform !== "win32" }, (context) => {
        const { root, run, short, input, output, request } = requestFixture(context);
        const temp = path.join(root, "actual-temp");
        fs.mkdirSync(temp);
        const validate = resultValidator(run);
        const component = `${temp}.`;
        const variables = { TEMP: component, TMP: short };
        const machine = run([operation, "--request", request], { operation: "machine", variables });
        assert.deepEqual(fs.readdirSync(temp), [], "The underlying TEMP directory still contains tool probes.");
        const human = run(["--output", output, input], { operation, variables });
        assertDirectoryRefusal({ human, machine, validate, variable: "TEMP", reason: "trailing-dot-or-space", component });
        assert.equal(fs.existsSync(output), false);
        assert.deepEqual(fs.readdirSync(temp), []);
        assert.deepEqual(fs.readdirSync(short), []);
    });

    for (const variable of ["TEMP", "TMP"]) {
        test(`Windows ${operation} refuses unsupported scratch path forms in ${variable}`, { skip: process.platform !== "win32" }, (context) => {
            const { root, run, short, input, output, request } = requestFixture(context);
            const actual = path.join(root, "actual-scratch");
            const cwd = path.join(root, "cwd");
            fs.mkdirSync(actual);
            fs.mkdirSync(cwd);
            const validate = resultValidator(run);
            for (const [component, reason] of [[path.toNamespacedPath(actual), "device-namespace"],
                [`${actual}:stream`, "alternate-stream"], [`${actual} `, "trailing-dot-or-space"],
                [path.join(`${actual}.`, "nested"), "trailing-dot-or-space"]]) {
                const variables = { TEMP: short, TMP: short, [variable]: component };
                const machine = run([operation, "--request", request], { operation: "machine", cwd, variables });
                const human = run(["--output", output, input], { operation, cwd, variables });
                assertDirectoryRefusal({ human, machine, validate, variable, reason, component });
                assert.equal(fs.existsSync(output), false);
                for (const directory of [actual, short, cwd]) { assert.deepEqual(fs.readdirSync(directory), []); }
            }
        });
    }
}

function unassignedDrive() {
    const powershell = path.join(process.env.SystemRoot, "System32/WindowsPowerShell/v1.0/powershell.exe");
    const drives = execFileSync(powershell, ["-NoProfile", "-NonInteractive", "-Command", "[IO.DriveInfo]::GetDrives().Name"],
        { encoding: "utf8", env: { ...process.env, PSMODULEANALYSISCACHEPATH: "NUL" } }).trim().split(/\r?\n/u);
    assert.ok(drives.includes(path.parse(process.env.SystemRoot).root), "Windows did not report its system drive.");
    return [..."ZYXWVUTSRQPONMLKJIHGFEDCBA"].map((letter) => `${letter}:\\`).find((drive) => !drives.includes(drive));
}

test("Windows refuses empty TEMP with no TMP before the helper touches the working directory",
    { skip: process.platform !== "win32" }, (context) => {
    const { root, run, output, request } = requestFixture(context);
    const cwd = path.join(root, "cwd");
    const profile = path.join(root, "profile");
    const cleanup = [];
    fs.mkdirSync(cwd);
    fs.mkdirSync(profile);
    denyDirectoryRight(cwd, "AD,WD", cleanup);
    try {
        const validate = resultValidator(run);
        for (const operation of ["plan", "convert"]) {
            const result = run([operation, "--request", request], {
                operation: "machine", cwd, variables: { TEMP: "", TMP: undefined, USERPROFILE: profile }
            });
            assert.equal(result.status, 3, result.stdout + result.stderr);
            assert.equal(result.stderr, "");
            const receipt = JSON.parse(result.stdout);
            assert.equal(validate(receipt), true, JSON.stringify(validate.errors));
            const [issue] = receipt.issues;
            assert.equal(issue.code, "setup-directory");
            assert.deepEqual(issue.params, { variable: "TEMP", path: "", filesystem: "empty-path" });
            assert.match(issue.message, /TEMP is empty.*writable local folder/u);
            assert.equal(fs.existsSync(output), false);
            assert.deepEqual(fs.readdirSync(cwd), []);
            assert.deepEqual(fs.readdirSync(profile), []);
        }
    } finally { cleanup.forEach((action) => action()); }
    });

for (const operation of ["plan", "convert"]) {
    for (const variable of ["TEMP", "TMP"]) {
        test(`Windows ${operation} refuses malformed ${variable} before creating scratch`,
            { skip: process.platform !== "win32" }, (context) => {
                const { root, run, short, input, output, request } = requestFixture(context);
                const cwd = path.join(root, "cwd");
                fs.mkdirSync(cwd);
                const cleanup = [];
                const validate = resultValidator(run);
                denyDirectoryRight(cwd, "AD,WD", cleanup);
                try {
                    for (const value of ["  ", "\t", `"${short}"`,
                        ...["part|name", "part<name", "part\tname", "part?name"].map((part) => path.join(short, part))]) {
                        const variables = { TEMP: short, TMP: short, [variable]: value };
                        const human = run(["--output", output, input], { operation, cwd, variables });
                        const machine = run([operation, "--request", request], { operation: "machine", cwd, variables });
                        assertDirectoryRefusal({ human, machine, validate, variable, reason: "malformed-path", component: value });
                        assert.equal(fs.existsSync(output), false);
                        assert.deepEqual(fs.readdirSync(cwd), []);
                        assert.deepEqual(fs.readdirSync(short), []);
                    }
                } finally { cleanup.forEach((action) => action()); }
            });
    }

    test(`Windows ${operation} accepts empty TMP like absent TMP without writing under the working directory`,
        { skip: process.platform !== "win32" }, (context) => {
            const { root, run, short, output, request } = requestFixture(context);
            const cwd = path.join(root, "cwd");
            const tmp = path.join(root, "tmp");
            const cleanup = [];
            fs.mkdirSync(cwd);
            fs.mkdirSync(tmp);
            const validate = resultValidator(run);
            denyDirectoryRight(cwd, "AD,WD", cleanup);
            try {
                assert.throws(() => fs.mkdirSync(path.join(cwd, "folder")), { code: "EPERM" });
                assert.throws(() => fs.writeFileSync(path.join(cwd, "file"), "probe"), { code: "EPERM" });
                for (const value of [undefined, "", tmp]) {
                    const variables = { TEMP: short, TMP: value };
                    const result = run([operation, "--request", request], { operation: "machine", cwd, variables });
                    assert.equal(result.status, 0, result.stdout + result.stderr);
                    assert.equal(result.stderr, "");
                    const receipt = JSON.parse(result.stdout);
                    assert.equal(validate(receipt), true, JSON.stringify(validate.errors));
                    assert.equal(receipt.state, "complete");
                    if (operation === "convert") {
                        execFileSync("qpdf", ["--check", output], { stdio: "pipe" });
                        fs.unlinkSync(output);
                    }
                    for (const directory of [cwd, short, tmp]) { assert.deepEqual(fs.readdirSync(directory), []); }
                }
            } finally { cleanup.forEach((action) => action()); }
        });

    test(`Windows ${operation} names the unavailable TEMP or TMP drive in human and machine output`,
        { skip: process.platform !== "win32" }, (context) => {
            const drive = unassignedDrive();
            if (!drive) { context.skip("Requires an unassigned Windows drive letter."); return; }
            const { run, short, input, output, request } = requestFixture(context);
            const validate = resultValidator(run);
            for (const [variable, nativeCode] of [["TMP", -2147024893], ["TEMP", "ENOENT"]]) {
                const variables = { TEMP: short, TMP: short, [variable]: path.join(drive, "not-present", "scratch") };
                const human = run(["--output", output, input], { operation, variables });
                const machine = run([operation, "--request", request], { operation: "machine", variables });
                const code = assertDirectoryRefusal({ human, machine, validate, variable, reason: "missing", component: drive });
                assert.equal(code, nativeCode);
                assert.equal(fs.existsSync(output), false);
                assert.deepEqual(fs.readdirSync(short), []);
            }
        });
}

function assertSetupPriority(run, { destination, expected, variables, filesystem, validate, request, input }) {
    const status = expected === "setup-directory" ? 3 : 2;
    for (const operation of ["plan", "convert"]) {
        const human = run(["--output", destination, path.join(path.dirname(input), "*.png")], { operation, variables });
        const machine = run([operation, "--request", request], { operation: "machine", variables });
        assert.equal(machine.status, status, machine.stdout + machine.stderr);
        assert.equal(machine.stderr, "");
        const receipt = JSON.parse(machine.stdout);
        assert.equal(validate(receipt), true, JSON.stringify(validate.errors));
        const [issue] = receipt.issues;
        assert.equal(issue.code, expected);
        if (status === 3) { assert.equal(issue.params.filesystem, filesystem); }
        assert.equal(human.status, status, human.stdout + human.stderr);
        const humanText = (human.stdout + human.stderr).replace(/[\u2066-\u2069]/gu, "");
        assert.ok(humanText.includes(issue.message), humanText);
    }
}

test("Windows checks invalid destinations before temporary setup on both CLI surfaces", { skip: process.platform !== "win32" }, (context) => {
    const { root, run, short, input, output, request } = requestFixture(context);
    const validate = resultValidator(run);
    for (const [destination, expected] of [
        [path.join(root, "absent", "out.pdf"), "destination-missing"],
        [path.join(root, "out.txt"), "destination-filename"],
        [output, "setup-directory"]
    ]) {
        fs.writeFileSync(request, JSON.stringify({ schemaVersion: 3, contract: "image-files-to-pdf/request/destination",
            inputs: [input], destination: { kind: "file", path: destination } }));
        for (const [variables, filesystem] of [[{ TEMP: short, TMP: "  " }, "malformed-path"],
            [{ TEMP: "", TMP: undefined }, "empty-path"]]) {
            assertSetupPriority(run, { destination, expected, variables, filesystem, validate, request, input });
        }
    }
    assert.deepEqual(fs.readdirSync(short), []);
    assert.equal(fs.existsSync(output), false);
});

for (const operation of ["plan", "convert"]) {
    test(`Windows ${operation} reports denied creation in TEMP or TMP in human and machine output`,
        { skip: process.platform !== "win32" }, (context) => {
            const { root, run, short, input, output, request } = requestFixture(context);
            const denied = path.join(root, "denied");
            const cleanup = [];
            fs.mkdirSync(denied);
            denyDirectoryRight(denied, "AD", cleanup);
            try {
                assert.throws(() => fs.mkdirSync(path.join(denied, "probe")), { code: "EPERM" });
                const validate = resultValidator(run);
                for (const [variable, variables, nativeCode] of [
                    ["TEMP", { TEMP: denied, TMP: short }, "EPERM"],
                    ["TMP", { TEMP: short, TMP: denied }, -2147024891],
                    ["TEMP", { TEMP: denied, TMP: undefined }, -2147024891],
                    ["TEMP", { TEMP: denied, TMP: "" }, -2147024891]
                ]) {
                    const human = run(["--output", output, input], { operation, variables });
                    const machine = run([operation, "--request", request], { operation: "machine", variables });
                    const code = assertDirectoryRefusal({ human, machine, validate, variable, reason: "denied", component: denied });
                    assert.equal(code, nativeCode);
                    assert.equal(fs.existsSync(output), false);
                    assert.deepEqual(fs.readdirSync(short), []);
                    assert.deepEqual(fs.readdirSync(denied), []);
                }
            } finally { cleanup.forEach((action) => action()); }
        });
}

for (const variable of ["TEMP", "TMP"]) {
    for (const operation of ["plan", "convert"]) {
        test(`Windows ${operation} names a file blocking ${variable} in human and machine output`,
            { skip: process.platform !== "win32" }, (context) => {
                const { root, run, short, input, output, request } = requestFixture(context);
                const blocker = path.join(root, "blocker");
                const missing = path.join(root, "missing", "nested");
                fs.writeFileSync(blocker, "keep");
                const validate = resultValidator(run);
                for (const [value, reason, component] of [[blocker, "not-a-folder", blocker],
                    [path.join(blocker, "child"), "not-a-folder", blocker],
                    ...(variable === "TEMP" ? [[missing, "missing", missing]] : [])]) {
                    const variables = { TEMP: short, TMP: short, [variable]: value };
                    const human = run(["--output", output, input], { operation, variables });
                    const machine = run([operation, "--request", request], { operation: "machine", variables });
                    const code = assertDirectoryRefusal({ human, machine, validate, variable, reason, component });
                    assert.equal(typeof code, variable === "TEMP" ? "string" : "number");
                    assert.equal(fs.existsSync(output), false);
                    assert.deepEqual(fs.readdirSync(short), []);
                    assert.equal(fs.readFileSync(blocker, "utf8"), "keep");
                }
            });
    }
}

for (const [variable, length, issue] of [["TEMP", 230, "setup-directory"], ["TMP", 241, "windows-platform"]]) {
    for (const operation of ["plan", "convert"]) {
        test(`Windows machine ${operation} reports a long ${variable} in a schema-valid receipt`, { skip: process.platform !== "win32" }, (context) => {
            const { root, run, short, output, request } = requestFixture(context);
            const long = path.join(root, "t".repeat(length - root.length - 1));
            fs.mkdirSync(long);
            assertFailedReceipt(run, { operation, request, variables: { TEMP: short, TMP: short, [variable]: long }, issue });
            assert.equal(fs.existsSync(output), false);
            assert.deepEqual(fs.readdirSync(short), []);
            assert.deepEqual(fs.readdirSync(long), []);
        });
    }
}
