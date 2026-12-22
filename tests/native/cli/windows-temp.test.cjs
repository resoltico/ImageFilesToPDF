"use strict";

const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const Ajv = require("ajv/dist/2020");
const { fixture } = require("../../integration/lib/workspace-fixture.cjs");
const { pngFixtures } = require("../../integration/lib/png-fixtures.cjs");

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
    const tmp = path.join(root, "missing");
    const input = path.join(root, "small.png");
    const output = path.join(root, "out.pdf");
    fs.mkdirSync(temp);
    fs.writeFileSync(input, pngFixtures().still);
    const result = run(["--output", output, input], { variables: { TEMP: temp, TMP: tmp } });
    assert.equal(result.status, 0, result.stdout + result.stderr);
    execFileSync("qpdf", ["--check", output], { stdio: "pipe" });
    assert.deepEqual(fs.readdirSync(temp), []);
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
    });
    assert.ok(human.stderr.includes(failure.message), human.stderr);
    assert.match(failure.message, reason === "missing" ? /does not exist/u : /is not a directory/u);
    assert.equal(typeof failure.diagnostic.code, variable === "TEMP" ? "string" : "number");
    assert.ok(failure.diagnostic.message);
}

for (const variable of ["TEMP", "TMP"]) {
    for (const operation of ["plan", "convert"]) {
        test(`Windows ${operation} names a file blocking ${variable} in human and machine output`,
            { skip: process.platform !== "win32" }, (context) => {
                const { root, run } = fixture(context);
                const short = path.join(root, "short");
                const blocker = path.join(root, "blocker");
                const input = path.join(root, "small.png");
                const output = path.join(root, "out.pdf");
                const request = path.join(root, "request.json");
                fs.mkdirSync(short);
                fs.writeFileSync(blocker, "keep");
                fs.writeFileSync(input, pngFixtures().still);
                fs.writeFileSync(request, JSON.stringify({ schemaVersion: 2, contract: "image-files-to-pdf/request/destination",
                    inputs: [input], destination: { kind: "file", path: output } }));
                const schema = run(["schema", "result"], { operation: "machine" });
                assert.equal(schema.status, 0, schema.stderr);
                const validate = new Ajv({ allErrors: true }).compile(JSON.parse(schema.stdout));
                for (const [value, reason, component] of [[blocker, "not-a-folder", blocker],
                    [path.join(blocker, "child"), "not-a-folder", blocker],
                    ...(variable === "TEMP" ? [[path.join(root, "missing"), "missing", path.join(root, "missing")]] : [])]) {
                    const variables = { TEMP: short, TMP: short, [variable]: value };
                    const human = run(["--output", output, input], { operation, variables });
                    const machine = run([operation, "--request", request], { operation: "machine", variables });
                    assertDirectoryRefusal({ human, machine, validate, variable, reason, component });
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
            const { root, run } = fixture(context);
            const short = path.join(root, "short");
            const long = path.join(root, "t".repeat(length - root.length - 1));
            fs.mkdirSync(short);
            fs.mkdirSync(long);
            const input = path.join(root, "small.png");
            const output = path.join(root, "out.pdf");
            const request = path.join(root, "request.json");
            fs.writeFileSync(input, pngFixtures().still);
            fs.writeFileSync(request, JSON.stringify({ schemaVersion: 2, contract: "image-files-to-pdf/request/destination",
                inputs: [input], destination: { kind: "file", path: output } }));
            assertFailedReceipt(run, { operation, request, variables: { TEMP: short, TMP: short, [variable]: long }, issue });
            assert.equal(fs.existsSync(output), false);
            assert.deepEqual(fs.readdirSync(short), []);
            assert.deepEqual(fs.readdirSync(long), []);
        });
    }
}
