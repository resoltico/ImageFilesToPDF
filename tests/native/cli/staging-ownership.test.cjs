"use strict";

const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const { fixture, image, POSIX } = require("../../integration/lib/workspace-fixture.cjs");

const cleanupNotice = /Staging entries from an interrupted run could not be safely removed/u;
const recoveryNotice = /Recovered from an interrupted earlier run/u;

function validate(file) {
    execFileSync("qpdf", ["--check", file], { stdio: "pipe" });
}

function interrupt({ root, workspaces, witness, run }, recorded) {
    const final = path.join(root, "first.pdf");
    const fault = recorded ? "crash-before-staged-link" : "crash-after-destination-staging";
    const crash = run(["--output", final, image], { fault, final });
    assert.equal(crash.signal, "SIGKILL", crash.stdout + crash.stderr);
    assert.equal(fs.existsSync(final), false);
    const file = fs.readFileSync(witness, "utf8");
    const [prior] = fs.readdirSync(workspaces);
    const journal = JSON.parse(fs.readFileSync(path.join(workspaces, prior, "retain"), "utf8"));
    const [area] = journal.staging;
    assert.equal(area.directory, path.dirname(file));
    assert.ok(area.owned);
    assert.equal(Object.hasOwn(area, "fileIdentity"), recorded);
    if (recorded) { validate(file); }
    else { assert.equal(fs.statSync(file).size, 0); }
    validate(path.join(workspaces, prior, journal.file));
    return file;
}

function convert({ root, run }, name) {
    const output = path.join(root, `${name}.pdf`);
    const result = run(["--output", output, image]);
    assert.equal(result.status, 0, result.stdout + result.stderr);
    validate(output);
    return result.stdout;
}

for (const recorded of [false, true]) {
    const identity = recorded ? "a mismatched identity" : "no recorded identity";
    test(`recovery preserves a staging-file replacement with ${identity}`, { skip: !POSIX }, (context) => {
        const fixturePaths = fixture(context);
        const { root, downloads, workspaces } = fixturePaths;
        const file = interrupt(fixturePaths, recorded);
        const removedOriginal = path.join(root, "held-original.pdf");
        fs.renameSync(file, removedOriginal);
        const replacement = "Unrelated synthetic occupant.";
        fs.writeFileSync(file, replacement);
        assert.notEqual(fs.statSync(file, { bigint: true }).ino, fs.statSync(removedOriginal, { bigint: true }).ino);
        const first = convert(fixturePaths, "new");
        assert.match(first, recoveryNotice);
        assert.match(first, cleanupNotice);
        assert.equal(fs.readFileSync(file, "utf8"), replacement);
        const second = convert(fixturePaths, "retry");
        assert.doesNotMatch(second, recoveryNotice);
        assert.match(second, cleanupNotice);
        assert.equal(fs.readFileSync(file, "utf8"), replacement);
        const [adopted] = fs.readdirSync(workspaces);
        assert.deepEqual(fs.readdirSync(path.join(workspaces, adopted)).sort(), ["owner.json", "retain"]);
        fs.unlinkSync(file);
        assert.doesNotMatch(convert(fixturePaths, "after-cleanup"), cleanupNotice);
        assert.equal(fs.existsSync(path.dirname(file)), false);
        assert.deepEqual(fs.readdirSync(workspaces), []);
        assert.deepEqual(fs.readdirSync(downloads), ["first.pdf"]);
        validate(path.join(downloads, "first.pdf"));
    });
}

test("recovery clears an owned empty stage or a fully recorded staging file", { skip: !POSIX }, (context) => {
    for (const recorded of [false, true]) {
        const fixturePaths = fixture(context);
        const { downloads, workspaces } = fixturePaths;
        const file = interrupt(fixturePaths, recorded);
        if (!recorded) { fs.unlinkSync(file); }
        const report = convert(fixturePaths, "new");
        assert.match(report, recoveryNotice);
        assert.doesNotMatch(report, cleanupNotice);
        assert.equal(fs.existsSync(path.dirname(file)), false);
        assert.deepEqual(fs.readdirSync(workspaces), []);
        assert.deepEqual(fs.readdirSync(downloads), ["first.pdf"]);
        validate(path.join(downloads, "first.pdf"));
    }
});
