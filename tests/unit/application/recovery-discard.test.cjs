"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");
const { recoverInterrupted } = require("../../../src/application/recovery.js");
const { invalidPdf } = require("../../../src/core/pdf-validation.js");
const { OperationError, UserCanceled } = require("../../../src/core/errors.js");
const { workspace, staged, facts, journal, fixture } = require("../ports/interrupted-recovery-fixture.cjs");

test("an operational recheck failure cannot authorize discard even when the parser rejects the PDF", async () => {
    const { job, files, discarded, claims } = fixture();
    const unavailable = new OperationError("Candidate lookup failed.", { diagnostic: { message: "I/O error" } });
    job.operations.readPdf = () => {
        job.publication.recoveryFacts = () => { throw unavailable; };
        throw invalidPdf("pdfStructureInvalid");
    };
    const result = await recoverInterrupted(job, workspace, journal);
    assert.equal(result.release, false);
    assert.deepEqual(result.diagnostics.map(({ kind, issues }) => [kind, issues.map(({ message }) => message)]),
        [["interrupted-validation-deferred", ["Candidate lookup failed.", "The private PDF has invalid structure."]]]);
    assert.deepEqual([files.has(staged), discarded, claims], [true, [], []]);
});

for (const patch of [{ identity: "different" }, { size: 15 }, { version: "changed" }, { entryIdentity: "1:2:4" }]) {
    test(`a recorded discard cannot remove a staged file with different ${Object.keys(patch)[0]}`, async () => {
        const { job, files } = fixture();
        const replacement = { ...facts, ...patch };
        files.set(staged, replacement);
        const outcome = await recoverInterrupted(job, workspace, { ...journal, discarded: facts });
        assert.deepEqual(outcome, { release: false, diagnostics: [{ kind: "interrupted-private-copy-retained", path: staged }] });
        assert.equal(files.get(staged), replacement);
    });
}

test("a recorded discard retains work when identity cannot be observed again", async () => {
    const { job } = fixture();
    const discarded = { ...journal, discarded: facts };
    job.operations.removeFile = () => assert.fail("A lost observation does not authorize removal.");
    const unavailable = new OperationError("The staged file could not be inspected.");
    job.publication.recoveryFacts = () => { throw unavailable; };
    const outcome = await recoverInterrupted(job, workspace, discarded);
    assert.equal(outcome.release, false);
    assert.deepEqual(outcome.diagnostics.map(({ kind, stage, message, path }) => ({ kind, stage, message, path })), [
        { kind: undefined, stage: "recovery", message: unavailable.message, path: undefined },
        { kind: "interrupted-private-copy-retained", stage: undefined, message: undefined, path: staged }
    ]);
    const canceled = new UserCanceled();
    const unexpected = new Error("unexpected fault");
    for (const failure of [canceled, unexpected]) {
        job.publication.recoveryFacts = () => { throw failure; };
        await assert.rejects(recoverInterrupted(job, workspace, discarded), (error) => error === failure);
    }
});
