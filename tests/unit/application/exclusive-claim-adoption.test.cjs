"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");
const { recoverInterrupted } = require("../../../src/application/recovery.js");
const { OperationError, UserCanceled } = require("../../../src/core/errors.js");
const { runOutcome } = require("../../../src/core/outcomes.js");
const { reportSections } = require("../../../src/core/run-report.js");

const workspace = "/state/adopted";
const staged = `${workspace}/staged-0.pdf`;
const target = "/photos/out.pdf";
const facts = { identity: "previous", size: 12, version: "unchanged", entryIdentity: "1:2:3" };
const atomic = (path) => ({ path, strategy: "hard-link", parentIdentity: "1:49" });
const journal = { file: "staged-0.pdf", intended: target, pages: 2, claim: atomic(target), staging: [] };
const fallback = (path) => ({ path, strategy: "exclusive-create", parentIdentity: "1:49:3", volume: null });

function fixture(error) {
    const files = new Map([[staged, facts]]);
    const claims = [], discarded = [], publications = [], removedMarkers = [];
    const storage = {
        downloads: () => "/downloads/", rememberPublished: (path) => publications.push(path), entries: () => ["retain"],
        hasPendingStaging: () => false,
        remove: (marker) => removedMarkers.push(marker), rememberDiscarded: () => discarded.push(true),
        rememberClaim(path, recovery) { claims.push([path, recovery]); }
    };
    const job = {
        operations: {
            recoverStaging: () => [{ code: "cleanup" }], checkpoint: () => undefined,
            removeFile(path) { files.delete(path); return { state: "removed" }; }
        },
        progress: { phase: () => undefined },
        conversion: {
            pageCount: () => 2,
            validate() { if (error) { throw error; } }
        },
        publication: {
            comparePublishedCopies: () => true,
            facts: (path) => files.get(path) ?? {}, recoveryFacts: (path) => files.get(path) ?? null,
            link(from, to) { files.set(to, files.get(from)); return { state: "created" }; },
            actualPath: (path) => path
        },
        storage, destinationNames: { directoryIdentity: () => "1:49" }
    };
    return { job, claims, files, publications, removedMarkers, discarded };
}

test("adoption reports a complete exclusive claim without making another copy", async () => {
    for (const recovery of [false, true]) {
        const { job, claims, files, publications } = fixture();
        const path = recovery ? "/downloads/out.pdf" : target;
        const claim = fallback(path);
        const record = recovery ? { ...journal, recoveryClaim: claim } : { ...journal, claim };
        files.set(path, facts);
        job.publication.settleExclusiveClaim = (original, observed, entry) => {
            assert.deepEqual([original, observed, entry], [staged, facts, claim]);
            return Promise.resolve({ state: "complete", claimed: facts, directory: "1:49", volumeUUID: null });
        };
        job.publication.actualPath = (requested, copy, parent) => {
            assert.deepEqual([requested, copy, parent], [path, facts, "1:49"]);
            return requested;
        };
        const result = await recoverInterrupted(job, workspace, record);
        assert.deepEqual(result, { release: true, diagnostics: [{ kind: recovery ? "interrupted-recovery" : "interrupted-save", path }] });
        assert.deepEqual(claims, []);
        assert.deepEqual(publications, [path]);
        assert.equal(files.has(staged), false);
        assert.equal(files.get(path), facts);
        if (!recovery) {
            const sections = reportSections(runOutcome([], [], [], result.diagnostics));
            assert.equal(sections.at(-1).text, "An earlier run saved a PDF at /photos/out.pdf.");
        }
    }
});

for (const state of ["unrelated", "removed", "absent"]) {
    test(`adoption clears a settled ${state} claim before recovering to Downloads`, async () => {
        const { job, claims } = fixture();
        job.publication.settleExclusiveClaim = () => Promise.resolve({ state });
        const result = await recoverInterrupted(job, workspace, { ...journal, claim: fallback(target) });
        assert.equal(result.release, true);
        assert.deepEqual(claims, [[null, false], [atomic("/downloads/out.pdf"), true]]);
        const sections = reportSections(runOutcome([], [], [], result.diagnostics));
        if (state === "unrelated") { assert.equal(sections.at(-1).text, "A file already at /photos/out.pdf was left unchanged."); }
        else { assert.equal(sections.at(-1).text, "Recovered from an interrupted earlier run: /downloads/out.pdf"); }
    });
}

test("an unreadable claim keeps its original for retry", async () => {
    const { job, files, claims } = fixture();
    const record = { ...journal, claim: fallback(target) };
    const stopped = new UserCanceled();
    job.publication.settleExclusiveClaim = () => Promise.reject(stopped);
    await assert.rejects(() => recoverInterrupted(job, workspace, record), stopped);
    job.publication.settleExclusiveClaim = () => Promise.reject(new OperationError("Native I/O detail."));
    const result = await recoverInterrupted(job, workspace, record);
    assert.equal(result.release, false);
    assert.equal(result.diagnostics[0].kind, "interrupted-private-copy-retained");
    assert.equal(result.diagnostics[1].diagnostic.path, target);
    assert.equal(result.diagnostics[1].diagnostic.message, "Native I/O detail.");
    assert.equal(result.diagnostics[1].stage, "recovery");
    assert.deepEqual(claims, []);
    assert.equal(files.get(staged), facts);
});

test("unexpected settlement faults remain visible and keep the private PDF", async () => {
    const { job, files } = fixture();
    const record = { ...journal, claim: fallback(target) };
    const fault = new TypeError("Broken native bridge.");
    job.publication.settleExclusiveClaim = () => Promise.reject(fault);
    await assert.rejects(() => recoverInterrupted(job, workspace, record), fault);
    assert.equal(files.get(staged), facts);
});


