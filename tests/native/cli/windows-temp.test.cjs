"use strict";

const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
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

for (const [variable, length, issue] of [["TEMP", 230, "setup-directory"], ["TMP", 241, "windows-platform"]]) {
    test(`Windows detects a long ${variable} when the other temporary path is short`, { skip: process.platform !== "win32" }, (context) => {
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
        const result = run(["convert", "--request", request], { operation: "machine",
            variables: { TEMP: short, TMP: short, [variable]: long } });
        assert.equal(result.status, 3, result.stdout + result.stderr);
        const [failure] = JSON.parse(result.stdout).issues;
        assert.equal(failure.code, issue);
        assert.match(failure.message, /shorter, writable local folder/u);
        assert.equal(fs.existsSync(output), false);
        assert.deepEqual(fs.readdirSync(short), []);
        assert.deepEqual(fs.readdirSync(long), []);
    });
}
