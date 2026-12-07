"use strict";

const assert = require("node:assert/strict");
const { Buffer } = require("node:buffer");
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

const privateCleanupNotice = /A private PDF copy from an interrupted run could not be safely removed/u;

function recoverWithPrivateNameBlocked(area, copied = false) {
    const { downloads, workspaces, witness } = area;
    abandonedStage(area);
    const published = path.join(downloads, "first.pdf");
    const fault = copied ? "force-recovery-copy-and-refuse-private-removal" : "refuse-first-private-removal";
    const first = convertDuringAdoption(area, "recover", { fault, final: published });
    assert.match(first.stdout, /Recovered from an interrupted earlier run/u);
    assert.match(first.stdout, privateCleanupNotice);
    assert.doesNotMatch(first.stdout + first.stderr, /Forced first private PDF cleanup failure/u);
    const privateFile = fs.readFileSync(witness, "utf8");
    verifyPdf(published);
    const record = JSON.parse(fs.readFileSync(path.join(readAdopted(workspaces).directory, "retain"), "utf8"));
    assert.equal(record.published.path, published);
    assert.equal(record.published.original.identity === record.published.publicCopy.identity, !copied);
    assert.equal(fs.statSync(privateFile, { bigint: true }).ino === fs.statSync(published, { bigint: true }).ino, !copied);
    return { privateFile, published };
}

function editPublishedLink({ privateFile, published }) {
    const before = fs.statSync(privateFile, { bigint: true });
    fs.appendFileSync(published, "\n% Audit edit to the published PDF\n");
    verifyPdf(published);
    const current = fs.statSync(privateFile, { bigint: true });
    assert.equal(current.ino, before.ino);
    assert.equal(current.ino, fs.statSync(published, { bigint: true }).ino);
    assert.ok(current.size > before.size);
}

function verifySettledPublication(area, published, name) {
    const expected = fs.readFileSync(published);
    const retry = convertDuringAdoption(area, name);
    assert.doesNotMatch(retry.stdout, /Recovered from an interrupted earlier run/u);
    assert.doesNotMatch(retry.stdout, privateCleanupNotice);
    assert.deepEqual(fs.readdirSync(area.workspaces), []);
    assert.deepEqual(fs.readdirSync(area.downloads), ["first.pdf"]);
    assert.deepEqual(fs.readFileSync(published), expected);
    verifyPdf(published);
}

for (const edited of [false, true]) {
    test(`recovery removes the private hard-link name after ${edited ? "a public edit" : "an unchanged publication"}`, { skip: !POSIX }, (context) => {
        const area = fixture(context);
        const names = recoverWithPrivateNameBlocked(area);
        if (edited) { editPublishedLink(names); }
        verifySettledPublication(area, names.published, "retry");
    });
}

for (const replacePrivate of [false, true]) {
    test(`recovery defers an edited hard link when ${replacePrivate ? "the private name is replaced" : "the public name is unavailable"}`, { skip: !POSIX }, (context) => {
        const area = fixture(context);
        const names = recoverWithPrivateNameBlocked(area);
        editPublishedLink(names);
        const unavailable = replacePrivate ? names.privateFile : names.published;
        const held = path.join(area.root, "held-original.pdf");
        fs.renameSync(unavailable, held);
        if (replacePrivate) { fs.writeFileSync(unavailable, "Unrelated private occupant."); }
        const retry = convertDuringAdoption(area, "deferred");
        assert.match(retry.stdout, privateCleanupNotice);
        assert.doesNotMatch(retry.stdout, /Recovered from an interrupted earlier run/u);
        const adopted = readAdopted(area.workspaces);
        const deferredPrivate = path.join(adopted.directory, "staged-0.pdf");
        assert.ok(adopted.entries.includes("retain"));
        if (replacePrivate) {
            assert.equal(fs.readFileSync(deferredPrivate, "utf8"), "Unrelated private occupant.");
            fs.unlinkSync(deferredPrivate);
            fs.renameSync(held, deferredPrivate);
        } else {
            verifyPdf(deferredPrivate);
            fs.renameSync(held, names.published);
        }
        verifySettledPublication(area, names.published, "settled");
    });
}

test("machine recovery keeps the native private removal failure in diagnostics", { skip: !POSIX }, (context) => {
    const area = fixture(context);
    const { root, run, workspaces } = area;
    recoverWithPrivateNameBlocked(area);
    const request = path.join(root, "repeat.json");
    fs.writeFileSync(request, JSON.stringify({
        schemaVersion: 2, contract: "image-files-to-pdf/request/destination", inputs: [image],
        destination: { kind: "file", path: path.join(root, "machine.pdf") }
    }));
    const retry = run(["convert", "--request", request], { operation: "machine", fault: "refuse-first-private-removal" });
    assert.equal(retry.status, 0, retry.stdout + retry.stderr);
    const receipt = parseReceipt(retry.stdout);
    const cleanup = receipt.diagnostics.find(({ code }) => code === "cleanup");
    assert.equal(cleanup?.diagnostic.message, "Forced first private PDF cleanup failure.");
    assert.ok(receipt.diagnostics.some(({ kind }) => kind === "interrupted-private-copy-retained"));
    assert.ok(readAdopted(workspaces).entries.includes("retain"));
});

function makePublicUnavailable({ root }, { privateFile, published }, copied, replace) {
    const held = path.join(root, "held-public.pdf");
    if (copied) { fs.renameSync(published, held); }
    else { fs.unlinkSync(published); }
    assert.equal(fs.statSync(privateFile).nlink, 1);
    if (!replace) { return null; }
    fs.copyFileSync(path.join(root, "recover.pdf"), published, fs.constants.COPYFILE_EXCL);
    fs.appendFileSync(published, "\n% Independent replacement PDF\n");
    verifyPdf(published);
    return fs.readFileSync(published);
}

for (const copied of [false, true]) {
    for (const replace of [false, true]) {
        const strategy = copied ? "independent copy" : "hard link";
        const missing = replace ? "replaced" : "missing";
        test(`an unchanged private PDF stays when its public ${strategy} is ${missing}`, { skip: !POSIX }, (context) => {
            const area = fixture(context);
            const names = recoverWithPrivateNameBlocked(area, copied);
            const original = fs.readFileSync(names.privateFile);
            const replacement = makePublicUnavailable(area, names, copied, replace);
            const retry = convertDuringAdoption(area, "unavailable");
            assert.match(retry.stdout, privateCleanupNotice);
            assert.doesNotMatch(retry.stdout, /Recovered from an interrupted earlier run/u);
            const adopted = readAdopted(area.workspaces);
            const privateFile = path.join(adopted.directory, "staged-0.pdf");
            assert.ok(adopted.entries.includes("retain"));
            assert.deepEqual(fs.readFileSync(privateFile), original);
            verifyPdf(privateFile);
            assert.deepEqual(fs.readdirSync(area.downloads), replace ? ["first.pdf"] : []);
            if (replace) {
                assert.deepEqual(fs.readFileSync(names.published), replacement);
                fs.renameSync(names.published, path.join(area.root, "held-replacement.pdf"));
            }
            if (copied) { fs.renameSync(path.join(area.root, "held-public.pdf"), names.published); }
            else { fs.linkSync(privateFile, names.published); }
            verifySettledPublication(area, names.published, "restored");
        });
    }
}


for (const truncate of [false, true]) {
    const damage = truncate ? "truncated" : "corrupted at the same size";
    test(`recovery preserves the valid private PDF when its independent public copy is ${damage}`, { skip: !POSIX }, (context) => {
        const area = fixture(context);
        const names = recoverWithPrivateNameBlocked(area, true);
        const original = fs.readFileSync(names.privateFile);
        const before = fs.statSync(names.published, { bigint: true });
        const corrupted = Buffer.alloc(truncate ? 0 : original.length);
        fs.writeFileSync(names.published, corrupted);
        const now = fs.statSync(names.published, { bigint: true });
        assert.equal(now.ino, before.ino);
        assert.equal(now.birthtimeNs, before.birthtimeNs);
        const retry = convertDuringAdoption(area, "corrupt-public");
        assert.match(retry.stdout, privateCleanupNotice);
        assert.doesNotMatch(retry.stdout, /Recovered from an interrupted earlier run/u);
        const adopted = readAdopted(area.workspaces);
        const privateFile = path.join(adopted.directory, "staged-0.pdf");
        assert.ok(adopted.entries.includes("retain"));
        assert.deepEqual(fs.readFileSync(privateFile), original);
        verifyPdf(privateFile);
        assert.deepEqual(fs.readFileSync(names.published), corrupted);
        assert.deepEqual(fs.readdirSync(area.downloads), ["first.pdf"]);
        fs.writeFileSync(names.published, original);
        verifySettledPublication(area, names.published, "repaired");
    });
}

test("recovery clears the private PDF when its independent public copy is intact", { skip: !POSIX }, (context) => {
    const area = fixture(context);
    const names = recoverWithPrivateNameBlocked(area, true);
    verifySettledPublication(area, names.published, "intact");
});
