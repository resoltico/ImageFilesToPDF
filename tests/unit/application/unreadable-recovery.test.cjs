"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");
const { recoverInterrupted } = require("../../../src/application/recovery.js");
const { invalidPdf } = require("../../../src/core/pdf-validation.js");
const { reportSections } = require("../../../src/core/run-report.js");
const { runOutcome } = require("../../../src/core/outcomes.js");
const { workspace, staged, facts, fixture } = require("../ports/interrupted-recovery-fixture.cjs");

for (const scenario of ["valid", "invalid", "downloads-missing"]) {
    test(`an unreadable record is handled once for a candidate that is ${scenario}`, async () => {
        const { job, files } = fixture(scenario === "invalid" ? invalidPdf("pdfStructureInvalid") : undefined);
        const replacements = [];
        job.storage.replaceJournal = (marker, record) => replacements.push({ marker, record });
        if (scenario === "downloads-missing") { job.storage.downloads = () => null; }
        const result = await recoverInterrupted(job, workspace, null, "retain");
        assert.deepEqual(replacements, [{ marker: "retain", record: {
            version: 8, file: "staged-0.pdf", intended: `${workspace}/Recovered PDF.pdf`,
            pages: null, claim: null, staging: []
        } }]);
        const summary = reportSections(runOutcome([], [], [], result.diagnostics)).at(-1).text;
        if (scenario === "valid") {
            assert.equal(result.release, true);
            assert.deepEqual(result.diagnostics, [{ kind: "unreadable-journal-recovered", path: "/downloads/Recovered PDF.pdf" }]);
            assert.equal(files.get("/downloads/Recovered PDF.pdf"), facts);
            assert.equal(files.has(staged), false);
            assert.equal(summary, "An unreadable earlier recovery record was cleared. Its PDF is at /downloads/Recovered PDF.pdf.");
        } else if (scenario === "invalid") {
            assert.equal(result.release, true);
            assert.deepEqual(result.diagnostics, [{ kind: "unreadable-journal-cleared", path: staged }]);
            assert.equal(files.has(staged), false);
            assert.equal(summary, `An unreadable earlier recovery record for ${staged} was cleared. No valid PDF remained there.`);
        } else {
            assert.equal(result.release, false);
            assert.deepEqual(result.diagnostics, [{ kind: "unreadable-journal-deferred", path: staged }]);
            assert.equal(files.get(staged), facts);
            assert.equal(summary, `An unreadable earlier recovery record for ${staged} was replaced. Restore Downloads or access to the file, then run a conversion to retry.`);
        }
    });
}

test("unreadable-record recovery keeps independent staging cleanup details", async () => {
    const { job } = fixture();
    job.storage.replaceJournal = () => undefined;
    job.storage.hasPendingStaging = () => true;
    const result = await recoverInterrupted(job, workspace, null, "retain");
    assert.deepEqual(result.diagnostics, [
        { kind: "unreadable-journal-recovered", path: "/downloads/Recovered PDF.pdf" },
        { kind: "interrupted-staging-retained", path: workspace }
    ]);
});

test("a confirmed recovery reports private cleanup once when removal is deferred", async () => {
    const { job, files } = fixture();
    const cleanup = { code: "cleanup", stage: "cleanup", message: "Cannot remove the private PDF." };
    job.storage.replaceJournal = () => undefined;
    job.operations.removeFile = () => ({ state: "failed", issue: cleanup });
    const result = await recoverInterrupted(job, workspace, null, "retain");
    assert.equal(result.release, false);
    assert.equal(files.get(staged), facts);
    assert.equal(files.get("/downloads/Recovered PDF.pdf"), facts);
    assert.deepEqual(result.diagnostics, [
        { kind: "unreadable-journal-recovered", path: "/downloads/Recovered PDF.pdf" },
        cleanup
    ]);
});
