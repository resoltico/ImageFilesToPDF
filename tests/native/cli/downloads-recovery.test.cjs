"use strict";

const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const { parseReceipt } = require("../../integration/lib/receipt.cjs");
const { fixture, image, POSIX } = require("../../integration/lib/workspace-fixture.cjs");

function abandonedStage({ root, workspaces, witness, run }) {
    const originalFolder = path.join(root, "previous destination");
    fs.mkdirSync(originalFolder);
    const final = path.join(originalFolder, "first.pdf");
    const result = run(["--output", final, image], { fault: "crash-before-staged-link", final });
    assert.equal(result.signal, "SIGKILL", result.stdout + result.stderr);
    const file = fs.readFileSync(witness, "utf8");
    const [prior] = fs.readdirSync(workspaces);
    const journal = JSON.parse(fs.readFileSync(path.join(workspaces, prior, "retain"), "utf8"));
    assert.deepEqual(journal.staging.map(({ directory }) => directory), [path.dirname(file)]);
    assert.ok(journal.staging[0].fileIdentity);
    execFileSync("qpdf", ["--check", path.join(workspaces, prior, journal.file)], { stdio: "pipe" });
    return { directory: path.dirname(file), originalFolder };
}

function recoverWithCleanupFailure({ root, downloads, witness, run }) {
    const recovered = path.join(downloads, "first.pdf");
    const output = path.join(root, "fresh.pdf");
    const request = path.join(root, "request.json");
    fs.writeFileSync(request, JSON.stringify({
        schemaVersion: 2, contract: "image-files-to-pdf/request/destination", inputs: [image],
        destination: { kind: "file", path: output }
    }));
    const result = run(["convert", "--request", request], { operation: "machine", fault: "staging-cleanup-fails", final: recovered });
    assert.equal(result.status, 0, result.stdout + result.stderr);
    const receipt = parseReceipt(result.stdout);
    assert.deepEqual(receipt.documents.map(({ state }) => state), ["saved"]);
    const pending = fs.readFileSync(witness, "utf8");
    assert.equal(path.dirname(pending), downloads);
    assert.deepEqual(fs.readdirSync(pending), []);
    const cleanup = receipt.diagnostics.find(({ code }) => code === "cleanup");
    assert.equal(cleanup?.diagnostic.path, pending);
    assert.equal(cleanup?.diagnostic.message, "Forced staging cleanup failure.");
    for (const file of [output, recovered]) { execFileSync("qpdf", ["--check", file], { stdio: "pipe" }); }
    return { pending, recovered };
}

test("adoption retains only unresolved Downloads staging, then clears it without another recovery", { skip: !POSIX }, (context) => {
    const area = fixture(context);
    const { root, workspaces, downloads, run } = area;
    const prior = abandonedStage(area);
    const { pending, recovered } = recoverWithCleanupFailure(area);
    assert.equal(fs.existsSync(prior.directory), false);
    const adopted = fs.readdirSync(workspaces);
    assert.equal(adopted.length, 1, "The unresolved Downloads stage must keep its recovery record.");
    const remaining = JSON.parse(fs.readFileSync(path.join(workspaces, adopted[0], "retain"), "utf8"));
    assert.equal(remaining.published, recovered);
    assert.deepEqual(remaining.staging.map(({ directory }) => directory), [pending]);
    fs.rmdirSync(prior.originalFolder);
    const retry = path.join(root, "retry.pdf");
    const later = run(["--output", retry, image]);
    assert.equal(later.status, 0, later.stdout + later.stderr);
    assert.doesNotMatch(later.stdout, /Recovered from an interrupted earlier run|Staging entries from an interrupted run/u);
    execFileSync("qpdf", ["--check", retry], { stdio: "pipe" });
    assert.equal(fs.existsSync(pending), false);
    assert.deepEqual(fs.readdirSync(downloads), ["first.pdf"]);
    assert.deepEqual(fs.readdirSync(workspaces), []);
});
