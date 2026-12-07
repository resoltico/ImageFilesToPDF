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
    assert.equal(remaining.published.path, recovered);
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

function verifyPdf(file) {
    execFileSync("qpdf", ["--check", file], { stdio: "pipe" });
}

function leaveTwoCandidates({ root, workspaces, downloads, run }) {
    const album = path.join(root, "album");
    fs.mkdirSync(album);
    fs.rmdirSync(downloads);
    for (const name of ["first.jpg", "second.jpg"]) { fs.copyFileSync(image, path.join(album, name)); }
    const result = run(["--beside-sources", "--mode", "separate", album], { fault: "refuse-destination", final: `${album}/` });
    assert.equal(result.status, 1, result.stdout + result.stderr);
    const [abandoned] = fs.readdirSync(workspaces);
    const directory = path.join(workspaces, abandoned);
    assert.deepEqual(fs.readdirSync(directory).filter((entry) => entry.startsWith("retain")), ["retain", "retain-staged-1.pdf"]);
    for (const name of ["staged-0.pdf", "staged-1.pdf"]) { verifyPdf(path.join(directory, name)); }
    fs.mkdirSync(downloads);
}

function convertDuringAdoption({ root, run }, output, options) {
    const target = path.join(root, `${output}.pdf`);
    const result = run(["--output", target, image], options);
    assert.equal(result.status, 0, result.stdout + result.stderr);
    verifyPdf(target);
    return result;
}

function readAdopted(workspaces) {
    const directories = fs.readdirSync(workspaces);
    assert.equal(directories.length, 1);
    const directory = path.join(workspaces, directories[0]);
    return { directory, entries: fs.readdirSync(directory).sort() };
}

function recoverFirstWithDeferredSecond(area) {
    const { downloads, workspaces, witness } = area;
    const recovered = path.join(downloads, "first.pdf");
    const first = convertDuringAdoption(area, "fresh", { fault: "defer-second-and-fail-downloads-stage", final: recovered });
    assert.match(first.stdout, /Recovered from an interrupted earlier run/u);
    assert.match(first.stdout, /Staging entries from an interrupted run could not be safely removed/u);
    assert.match(first.stdout, /An interrupted PDF could not be verified and remains in private storage/u);
    assert.doesNotMatch(first.stdout + first.stderr, /Forced staging cleanup failure/u);
    verifyPdf(recovered);
    const pending = fs.readFileSync(witness, "utf8");
    assert.equal(path.dirname(pending), downloads);
    assert.deepEqual(fs.readdirSync(pending), []);
    const adopted = readAdopted(workspaces);
    const journal = JSON.parse(fs.readFileSync(path.join(adopted.directory, "retain"), "utf8"));
    assert.equal(journal.published.path, recovered);
    return pending;
}

for (const failRemoval of [false, true]) {
    const scenario = failRemoval ? "after a retryable removal failure" : "while another journal is deferred";
    test(`recovery removes each settled private PDF ${scenario}`, { skip: !POSIX }, (context) => {
        const area = fixture(context);
        const { downloads, workspaces, witness } = area;
        leaveTwoCandidates(area);
        const pending = recoverFirstWithDeferredSecond(area);
        const fault = { fault: "defer-second-candidate" };
        if (failRemoval) {
            const rejected = convertDuringAdoption(area, "removal-failed", { fault: "defer-second-and-fail-private-removal" });
            assert.doesNotMatch(rejected.stdout, /Recovered from an interrupted earlier run/u);
            const firstPrivate = fs.readFileSync(witness, "utf8");
            assert.equal(path.basename(firstPrivate), "staged-0.pdf");
            verifyPdf(firstPrivate);
            assert.ok(readAdopted(workspaces).entries.includes("retain"));
        }
        const retry = convertDuringAdoption(area, "retry", fault);
        assert.doesNotMatch(retry.stdout, /Recovered from an interrupted earlier run/u);
        assert.equal(fs.existsSync(pending), false);
        assert.deepEqual(readAdopted(workspaces).entries, ["owner.json", "retain-staged-1.pdf", "staged-1.pdf"]);
        assert.deepEqual(fs.readdirSync(downloads), ["first.pdf"]);
        verifyPdf(path.join(readAdopted(workspaces).directory, "staged-1.pdf"));
        const last = convertDuringAdoption(area, "last");
        assert.match(last.stdout, /Recovered from an interrupted earlier run/u);
        assert.deepEqual(fs.readdirSync(downloads).sort(), ["first.pdf", "second.pdf"]);
        verifyPdf(path.join(downloads, "second.pdf"));
        assert.deepEqual(fs.readdirSync(workspaces), []);
    });
}
