"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");
const { recoverInterrupted } = require("../../../src/application/recovery.js");
const { OperationError, UserCanceled } = require("../../../src/core/errors.js");
const { runOutcome } = require("../../../src/core/outcomes.js");
const { reportSections } = require("../../../src/core/run-report.js");
const { execute } = require("../../../src/application/workflow.js");
const { settings, exactFixture, workflowOptions } = require("../ports/fake-workflow.cjs");

const workspace = "/state/adopted";
const staged = `${workspace}/staged-0.pdf`;
const target = "/photos/out.pdf";
const facts = { identity: "previous", size: 12 };
const journal = { file: "staged-0.pdf", intended: target, pages: 2, claim: target, staging: [] };

function fixture(error) {
    const files = new Map([[staged, facts]]);
    const claims = [], publications = [], removedMarkers = [];
    const storage = {
        downloads: () => "/downloads/", rememberPublished: (path) => publications.push(path), entries: () => ["retain"],
        remove: (marker) => removedMarkers.push(marker),
        rememberClaim(path, recovery) { claims.push([path, recovery]); }
    };
    const job = {
        operations: {
            recoverStaging: () => [{ code: "cleanup" }], verifyFile: () => undefined, checkpoint: () => undefined,
            removeFile(path) { files.delete(path); return { state: "removed" }; }
        },
        progress: { phase: () => undefined },
        conversion: {
            pageCount: () => 2,
            validate() { if (error) { throw error; } }
        },
        publication: {
            facts: (path) => files.get(path) ?? {},
            link(from, to) { files.set(to, files.get(from)); return { state: "created" }; },
            actualPath: (path) => path
        },
        storage
    };
    return { job, claims, files, publications, removedMarkers };
}

test("a revalidated interrupted candidate uses the Downloads claim and keeps possible publication information", async () => {
    const { job, claims, files, publications } = fixture();
    const recovery = await recoverInterrupted(job, workspace, journal);
    assert.deepEqual(recovery, { release: true,
        diagnostics: [{ kind: "interrupted-recovery", path: "/downloads/out.pdf", possibleCopy: target }] });
    assert.deepEqual(claims, [["/downloads/out.pdf", true]]);
    assert.deepEqual(publications, ["/downloads/out.pdf"]);
    assert.equal(files.has(staged), false);
    assert.equal(files.get("/downloads/out.pdf"), facts);
    const sections = reportSections(runOutcome([], [], [], [...recovery.diagnostics, { kind: "workspace-cleanup", path: "/debug" }]));
    assert.equal(sections.at(-1).text,
        "Recovered from an interrupted earlier run: /downloads/out.pdf\nAn earlier publication may also have left a copy at /photos/out.pdf.");
});

test("interrupted recovery distinguishes an unknown name, failed cleanup and unavailable Downloads", async () => {
    const { job, claims } = fixture();
    assert.deepEqual(await recoverInterrupted(job, workspace, { ...journal, published: target }), { release: true, diagnostics: [] });
    job.storage.downloads = () => null;
    assert.deepEqual(await recoverInterrupted(job, workspace, journal), { release: false, diagnostics: [] });
    assert.deepEqual(claims, []);
    job.storage.downloads = () => "/downloads/";
    const result = await recoverInterrupted(job, workspace, { ...journal, claim: null });
    assert.deepEqual(result.diagnostics, [{ kind: "interrupted-recovery", path: "/downloads/out.pdf" }]);
    const sections = reportSections(runOutcome([], [], [], result.diagnostics));
    assert.equal(sections.at(-1).text, "Recovered from an interrupted earlier run: /downloads/out.pdf");
});

test("interrupted recovery discards invalid bytes, but retains unverified candidates after Stop or faults", async () => {
    assert.deepEqual(await recoverInterrupted(fixture(new OperationError("Invalid PDF.")).job, workspace, journal),
        { release: true, diagnostics: [] });
    const timeout = new OperationError("Timed out.", { issues: [{ code: "native-timeout" }, { code: "cleanup" }] });
    for (const error of [new UserCanceled(), new TypeError("Validator fault."), timeout]) {
        await assert.rejects(() => recoverInterrupted(fixture(error).job, workspace, journal), error);
    }
});

test("conversion passes storage recovery the same page validator before opening its new workspace", async () => {
    const { app, caps, operations } = exactFixture();
    let invoked = false;
    const outcome = await execute({
        settings, inputItems: ["/page2.png"], destination: { kind: "file", path: "/output/exact.pdf" }
    }, workflowOptions(app, {
        capabilities: caps, operations, interaction: { kind: "unattended" },
        async reclaim(storage, recover) {
            assert.equal(storage, app.storage);
            const result = await recover(workspace, journal);
            assert.deepEqual(result, { release: true, diagnostics: [] });
            invoked = true;
            return [];
        }
    }));
    assert.equal(invoked, true);
    assert.equal(outcome.state, "complete");
});

test("recovery keeps an independent native claim-close fault in the adopted diagnostics", async () => {
    const { job } = fixture();
    const { link } = job.publication;
    job.publication.link = (from, to) => ({
        ...link(from, to), close() { throw new OperationError("Could not close the verified claim."); }
    });
    const recovery = await recoverInterrupted(job, workspace, journal);
    assert.deepEqual(recovery.diagnostics.map(({ kind, message }) => [kind, message]),
        [["interrupted-recovery", undefined], [undefined, "Could not close the verified claim."]]);
});

test("an interrupted fallback save reports its possible public claim when there is no original claim", async () => {
    const { job } = fixture();
    const result = await recoverInterrupted(job, workspace, { ...journal, claim: null, recoveryClaim: "/downloads/earlier.pdf" });
    assert.deepEqual(result.diagnostics, [{
        kind: "interrupted-recovery", path: "/downloads/out.pdf", possibleCopy: "/downloads/earlier.pdf"
    }]);
});


test("failure to clean earlier staging does not prevent recovering the private PDF", async () => {
    const { job, claims, files, publications, removedMarkers } = fixture();
    const pending = { ...journal, staging: [{ directory: "/photos/.ImageFilesToPDF-test", owned: "" }] };
    const retained = { kind: "interrupted-staging-retained", issues: [{ code: "cleanup" }] };
    const result = await recoverInterrupted(job, workspace, pending);
    assert.deepEqual(result, { release: false, diagnostics: [
        { kind: "interrupted-recovery", path: "/downloads/out.pdf", possibleCopy: target }, retained
    ] });
    assert.equal(files.has(staged), false);
    assert.deepEqual(publications, ["/downloads/out.pdf"]);
    assert.deepEqual(await recoverInterrupted(job, workspace, { ...pending, published: "/downloads/out.pdf" }), {
        release: false, diagnostics: [retained]
    });
    assert.deepEqual(claims, [["/downloads/out.pdf", true]]);
    assert.deepEqual(removedMarkers, [], "Keep the confirmed-publication journal while staging remains unresolved.");
    const text = reportSections(runOutcome([], [], [], result.diagnostics)).map((section) => section.text).join("\n");
    assert.match(text, /Staging entries from an interrupted run could not be safely removed\./u);
});

test("unresolved staging stays recorded when recovery is unavailable or validation refuses the candidate", async () => {
    for (const error of [undefined, new OperationError("Invalid PDF.")]) {
        const { job, claims } = fixture(error);
        job.storage.downloads = () => null;
        const result = await recoverInterrupted(job, workspace, { ...journal, staging: [{}] });
        assert.deepEqual(result, { release: false, diagnostics: [
            { kind: "interrupted-staging-retained", issues: [{ code: "cleanup" }] }
        ] });
        assert.deepEqual(claims, []);
    }
});
