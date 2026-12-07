"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");
const { recoverInterrupted } = require("../../../src/application/recovery.js");
const { invalidPdf } = require("../../../src/core/pdf-validation.js");
const { reportSections } = require("../../../src/core/run-report.js");
const { runOutcome } = require("../../../src/core/outcomes.js");
const { workspace, staged, facts, fixture } = require("../ports/interrupted-recovery-fixture.cjs");

for (const scenario of ["valid", "invalid", "downloads-missing"]) {
    test(`an unreadable record is handled once for a ${scenario} candidate`, async () => {
        const { job, files } = fixture(scenario === "invalid" ? invalidPdf("pdfStructureInvalid") : undefined);
        const replacements = [];
        job.storage.replaceJournal = (marker, record) => replacements.push({ marker, record });
        if (scenario === "downloads-missing") { job.storage.downloads = () => null; }
        const result = await recoverInterrupted(job, workspace, null, "retain");
        assert.equal(replacements.length, 1);
        assert.equal(replacements[0].marker, "retain");
        assert.equal(replacements[0].record.pages, null);
        assert.equal(replacements[0].record.file, "staged-0.pdf");
        const summary = reportSections(runOutcome([], [], [], result.diagnostics)).map(({ text }) => text).join("\n");
        if (scenario === "valid") {
            assert.equal(result.release, true);
            assert.equal(files.get("/downloads/Recovered PDF.pdf"), facts);
            assert.equal(files.has(staged), false);
            assert.match(summary, /Recovered PDF\.pdf/u);
        } else if (scenario === "invalid") {
            assert.equal(result.release, true);
            assert.equal(files.has(staged), false);
            assert.match(summary, /No valid PDF remained/u);
        } else {
            assert.equal(result.release, false);
            assert.equal(files.get(staged), facts);
            assert.match(summary, /Restore Downloads/u);
        }
    });
}
