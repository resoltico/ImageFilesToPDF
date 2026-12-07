"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");
const { recoverInterrupted } = require("../../../src/application/recovery.js");
const { invalidPdf } = require("../../../src/core/pdf-validation.js");
const { IssueError, OperationError, UserCanceled } = require("../../../src/core/errors.js");
const { runOutcome } = require("../../../src/core/outcomes.js");
const { reportSections } = require("../../../src/core/run-report.js");
const { execute } = require("../../../src/application/workflow.js");
const { settings, exactFixture, workflowOptions } = require("../ports/fake-workflow.cjs");

const workspace = "/state/adopted";
const staged = `${workspace}/staged-0.pdf`;
const target = "/photos/out.pdf";
const facts = { identity: "previous", size: 12, version: "unchanged", entryIdentity: "1:2:3" };
const atomic = (path) => ({ path, strategy: "hard-link", parentIdentity: "1:49" });
const journal = { file: "staged-0.pdf", intended: target, pages: 2, claim: atomic(target), staging: [] };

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

test("a revalidated interrupted candidate uses the Downloads claim and keeps possible publication information", async () => {
    const { job, claims, files, publications } = fixture();
    job.storage.hasPendingStaging = () => true;
    const recovery = await recoverInterrupted(job, workspace, journal);
    assert.deepEqual(recovery, { release: true, diagnostics: [
        { kind: "interrupted-recovery", path: "/downloads/out.pdf", possibleCopy: target },
        { kind: "interrupted-staging-retained" }
    ] });
    assert.deepEqual(claims, [[atomic("/downloads/out.pdf"), true]]);
    assert.deepEqual(publications, ["/downloads/out.pdf"]);
    assert.equal(files.has(staged), false);
    assert.equal(files.get("/downloads/out.pdf"), facts);
    const sections = reportSections(runOutcome([], [], [], [...recovery.diagnostics, { kind: "workspace-cleanup", path: "/debug" }]));
    assert.equal(sections.at(-2).text,
        "Recovered from an interrupted earlier run: /downloads/out.pdf\nAn earlier publication may also have left a copy at /photos/out.pdf.");
    assert.equal(sections.at(-1).text, "Staging entries from an interrupted run could not be safely removed.");
});

test("interrupted recovery distinguishes an unknown name, failed cleanup and unavailable Downloads", async () => {
    const { job, claims } = fixture();
    const already = fixture();
    already.files.set(target, facts);
    assert.deepEqual(await recoverInterrupted(already.job, workspace, { ...journal, published: { path: target, original: facts, publicCopy: facts } }), { release: true, diagnostics: [] });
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
    assert.deepEqual(await recoverInterrupted(fixture(invalidPdf("pdfStructureInvalid")).job, workspace, journal),
        { release: true, diagnostics: [] });
    const timeout = new OperationError("Timed out.", { issues: [{ code: "native-timeout" }, { code: "cleanup" }] });
    const unexpected = new IssueError("Unexpected error with a nonfatal issue.", { issues: [{ code: "operation" }] });
    for (const error of [new UserCanceled(), new TypeError("Validator fault."), timeout, unexpected]) {
        await assert.rejects(() => recoverInterrupted(fixture(error).job, workspace, journal), error);
    }
});

test("conversion passes storage recovery the same page validator before opening its new workspace", async () => {
    const { app, caps, operations } = exactFixture();
    let invoked = false;
    app.files.set(staged, { identity: "prior-pdf", size: 12, pages: 2 });
    const outcome = await execute({
        settings, inputItems: ["/page2.png"], destination: { kind: "file", path: "/output/exact.pdf" }
    }, workflowOptions(app, {
        capabilities: caps, operations, interaction: { kind: "unattended" },
        async reclaim(storage, recover) {
            assert.equal(storage, app.storage);
            const result = await recover(workspace, journal);
            assert.equal(result.release, true);
            assert.equal(result.diagnostics[0].kind, "interrupted-recovery");
            assert.deepEqual(app.commands.filter(([, verb]) => ["info", "validate"].includes(verb)).map(([, verb]) => verb),
                ["info", "validate"]);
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
    const result = await recoverInterrupted(job, workspace, { ...journal, claim: null, recoveryClaim: atomic("/downloads/earlier.pdf") });
    assert.deepEqual(result.diagnostics, [{
        kind: "interrupted-recovery", path: "/downloads/out.pdf", possibleCopy: "/downloads/earlier.pdf"
    }]);
});


test("failure to clean earlier staging does not prevent recovering the private PDF", async () => {
    const { job, claims, files, publications, removedMarkers } = fixture();
    const pending = { ...journal, staging: [{ directory: "/photos/.ImageFilesToPDF-test", owned: "" }] };
    job.storage.hasPendingStaging = () => true;
    const retained = { kind: "interrupted-staging-retained", issues: [{ code: "cleanup" }] };
    const result = await recoverInterrupted(job, workspace, pending);
    assert.deepEqual(result, { release: true, diagnostics: [
        { kind: "interrupted-recovery", path: "/downloads/out.pdf", possibleCopy: target }, retained
    ] });
    assert.equal(files.has(staged), false);
    assert.deepEqual(publications, ["/downloads/out.pdf"]);
    assert.deepEqual(await recoverInterrupted(job, workspace, { ...pending, published: { path: "/downloads/out.pdf", original: facts, publicCopy: facts } }), {
        release: true, diagnostics: [retained]
    });
    assert.deepEqual(claims, [[atomic("/downloads/out.pdf"), true]]);
    assert.deepEqual(removedMarkers, [], "Keep the confirmed-publication journal while staging remains unresolved.");
    const text = reportSections(runOutcome([], [], [], result.diagnostics)).map((section) => section.text).join("\n");
    assert.match(text, /Staging entries from an interrupted run could not be safely removed\./u);
});

test("unresolved staging stays recorded when recovery is unavailable or validation refuses the candidate", async () => {
    for (const error of [undefined, invalidPdf("pdfStructureInvalid")]) {
        const { job, claims } = fixture(error);
        job.storage.downloads = () => null;
        const result = await recoverInterrupted(job, workspace, { ...journal, staging: [{}] });
        assert.deepEqual(result, { release: Boolean(error), diagnostics: [
            { kind: "interrupted-staging-retained", issues: [{ code: "cleanup" }] }
        ] });
        assert.deepEqual(claims, []);
    }
});


test("discarded candidates are removed without revalidation while staging remains unresolved", async () => {
    const { job, files, discarded, claims } = fixture(invalidPdf("pdfStructureInvalid"));
    const pending = { ...journal, staging: [{}] };
    const cleanup = { kind: "interrupted-staging-retained", issues: [{ code: "cleanup" }] };
    assert.deepEqual(await recoverInterrupted(job, workspace, pending), { release: true, diagnostics: [cleanup] });
    assert.equal(files.has(staged), false);
    assert.deepEqual(discarded, [true]);
    job.conversion.pageCount = () => assert.fail("A discarded file must not be revalidated.");
    assert.deepEqual(await recoverInterrupted(job, workspace, { ...pending, discarded: true }), { release: true, diagnostics: [cleanup] });
    assert.deepEqual(claims, []);
});

test("operational validator failures retain the candidate for retry and render a public notice", async () => {
    const failure = new OperationError("Validator unavailable.", { diagnostic: { message: "private I/O detail" } });
    const { job, files, discarded, claims } = fixture(failure);
    const result = await recoverInterrupted(job, workspace, journal);
    assert.equal(result.release, false);
    assert.deepEqual([files.has(staged), discarded, claims], [true, [], []]);
    assert.deepEqual(result.diagnostics.map(({ kind, issues }) => [kind, issues[0].stage, issues[0].diagnostic.message]),
        [["interrupted-validation-deferred", "recovery", "private I/O detail"]]);
    const sections = reportSections(runOutcome([], [], [], result.diagnostics));
    assert.equal(sections.at(-1).text, "An interrupted PDF could not be verified and remains in private storage.");
    job.conversion.validate = () => undefined;
    assert.equal((await recoverInterrupted(job, workspace, journal)).release, true);
    assert.deepEqual(claims, [[atomic("/downloads/out.pdf"), true]]);
});

test("a failed removal leaves the discarded journal for a cleanup-only retry", async () => {
    const { job, files, discarded } = fixture(invalidPdf("pdfStructureInvalid"));
    const issue = { code: "cleanup", message: "Cannot remove file." };
    job.operations.removeFile = () => ({ state: "failed", issue });
    assert.deepEqual(await recoverInterrupted(job, workspace, journal), { release: false, diagnostics: [issue] });
    assert.deepEqual(discarded, [true]);
    assert.equal(files.has(staged), true);
    job.conversion.pageCount = () => assert.fail("The invalid file was already decided.");
    job.operations.removeFile = (file) => { files.delete(file); return { state: "removed" }; };
    assert.deepEqual(await recoverInterrupted(job, workspace, { ...journal, discarded: true }), { release: true, diagnostics: [] });
    assert.equal(files.has(staged), false);
});

test("an observed empty PDF is conclusively invalid", async () => {
    const { job, files, discarded } = fixture();
    files.set(staged, { identity: "empty", size: 0 });
    job.conversion.pageCount = () => assert.fail("An empty file needs no validator.");
    assert.deepEqual(await recoverInterrupted(job, workspace, journal), { release: true, diagnostics: [] });
    assert.equal(files.has(staged), false);
    assert.deepEqual(discarded, [true]);
});

test("a missing candidate needs no validation or removal and retains only unresolved staging", async () => {
    const { job, files, discarded, claims } = fixture();
    files.delete(staged);
    job.conversion.pageCount = () => assert.fail("An absent candidate must not be validated.");
    job.operations.removeFile = () => assert.fail("There is no candidate to remove.");
    assert.deepEqual(await recoverInterrupted(job, workspace, { ...journal, staging: [{}] }), {
        release: true, diagnostics: [{ kind: "interrupted-staging-retained", issues: [{ code: "cleanup" }] }]
    });
    assert.deepEqual(await recoverInterrupted(job, workspace, journal), { release: true, diagnostics: [] });
    assert.deepEqual([discarded, claims], [[], []]);
});

test("an operational recheck failure cannot authorize discard even when the parser rejects the PDF", async () => {
    const { job, files, discarded, claims } = fixture();
    const unavailable = new OperationError("Candidate lookup failed.", { diagnostic: { message: "I/O error" } });
    job.conversion.pageCount = () => {
        job.publication.recoveryFacts = () => { throw unavailable; };
        throw invalidPdf("pdfStructureInvalid");
    };
    const result = await recoverInterrupted(job, workspace, journal);
    assert.equal(result.release, false);
    assert.deepEqual(result.diagnostics.map(({ kind, issues }) => [kind, issues.map(({ message }) => message)]),
        [["interrupted-validation-deferred", ["Candidate lookup failed.", "The private PDF has invalid structure."]]]);
    assert.deepEqual([files.has(staged), discarded, claims], [true, [], []]);
});

test("adoption keeps the private PDF when recording confirmed recovery fails", async () => {
    const { job, files, removedMarkers } = fixture();
    job.storage.rememberPublished = () => { throw new OperationError("Cannot write the publication record."); };
    const result = await recoverInterrupted(job, workspace, journal);
    assert.equal(result.release, false);
    assert.equal(files.get("/downloads/out.pdf"), facts);
    assert.equal(files.get(staged), facts);
    assert.deepEqual(removedMarkers, []);
    assert.ok(result.diagnostics.some(({ message }) => message === "Cannot write the publication record."));
    assert.deepEqual(result.diagnostics.at(-1), { kind: "interrupted-private-copy-retained" });
});

test("cleanup of a published candidate verifies the private copy and never claims it again", async () => {
    const { job, files, claims } = fixture();
    const published = { ...journal, published: { path: target, original: facts, publicCopy: facts } };
    files.set(target, facts);
    const replacement = { ...facts, identity: "1:8", entryIdentity: "1:8:42", version: "changed" };
    files.set(staged, replacement);
    const refused = await recoverInterrupted(job, workspace, published);
    assert.equal(refused.release, false);
    assert.equal(refused.diagnostics[0].code, "cleanup");
    assert.equal(refused.diagnostics[0].stage, "cleanup");
    assert.equal(refused.diagnostics[0].message, "The original PDF could not be verified and was not removed.");
    assert.deepEqual(refused.diagnostics[0].diagnostic, { path: staged, expected: facts, observed: replacement, publicPath: target, publicObserved: facts });
    assert.equal(files.get(staged), replacement);
    const sections = reportSections(runOutcome([], [], [], refused.diagnostics));
    assert.equal(sections.at(-1).text, "A private PDF copy from an interrupted run could not be safely removed.");
    const reusedInode = { ...facts, entryIdentity: "1:2:4" };
    files.set(staged, reusedInode);
    assert.equal((await recoverInterrupted(job, workspace, published)).release, false);
    assert.equal(files.get(staged), reusedInode);
    files.set(staged, facts);
    assert.deepEqual(await recoverInterrupted(job, workspace, published), { release: true, diagnostics: [] });
    assert.equal(files.has(staged), false);
    assert.deepEqual(claims, []);
});

test("cleanup of a published candidate keeps the record when its private lookup fails", async () => {
    const { job, files } = fixture();
    const published = { ...journal, published: { path: target, original: facts, publicCopy: facts } };
    const refused = new OperationError("Private lookup failed.", { diagnostic: { code: "EIO", message: "Native detail." } });
    job.publication.recoveryFacts = () => { throw refused; };
    const outcome = await recoverInterrupted(job, workspace, published);
    assert.equal(outcome.release, false);
    assert.deepEqual(outcome.diagnostics[0].diagnostic, { path: staged, code: "EIO", message: "Native detail." });
    assert.equal(files.get(staged), facts);
    const failures = [
        new TypeError("Unexpected lookup fault."),
        new IssueError("Unexpected error with a nonfatal issue.", { issues: [{ code: "operation" }] }),
        new OperationError("Lookup was canceled.", { cause: new UserCanceled() }),
        new OperationError("Lookup could not close.", { issues: [{ code: "cleanup" }] })
    ];
    for (const failure of failures) {
        job.publication.recoveryFacts = () => { throw failure; };
        await assert.rejects(() => recoverInterrupted(job, workspace, published), failure);
    }
});

test("edited bytes can be unlinked only when both names still prove the recorded hard link", async () => {
    const changed = { ...facts, size: 15, version: "edited" };
    for (const [hardLink, publicCopy, sameIdentity, expectedRelease] of [
        [true, changed, true, true],
        [false, changed, true, false],
        [true, null, true, false],
        [true, { ...changed, entryIdentity: "1:2:4" }, true, false],
        [true, changed, false, false]
    ]) {
        const { job, files, claims } = fixture();
        const original = sameIdentity ? facts : { ...facts, entryIdentity: null };
        const recordedCopy = hardLink ? facts : { ...facts, identity: "1:9", entryIdentity: "1:9:3" };
        const published = { path: target, original, publicCopy: recordedCopy };
        files.set(staged, changed);
        if (publicCopy) { files.set(target, publicCopy); }
        const result = await recoverInterrupted(job, workspace, { ...journal, published });
        assert.equal(result.release, expectedRelease);
        assert.equal(files.has(staged), !expectedRelease);
        assert.equal(files.get(target) ?? null, publicCopy);
        assert.deepEqual(claims, []);
    }
});

test("failed unlink of a verified private name remains a cleanup-only retry", async () => {
    const { job, files, claims } = fixture();
    const published = { ...journal, published: { path: target, original: facts, publicCopy: facts } };
    files.set(target, facts);
    const cleanup = { code: "cleanup", diagnostic: { message: "Private unlink refused." } };
    const { removeFile } = job.operations;
    job.operations.removeFile = () => ({ state: "failed", issue: cleanup });
    const first = await recoverInterrupted(job, workspace, published);
    assert.deepEqual(first, { release: false, diagnostics: [cleanup, { kind: "interrupted-private-copy-retained" }] });
    assert.equal(files.get(staged), facts);
    job.operations.removeFile = removeFile;
    assert.deepEqual(await recoverInterrupted(job, workspace, published), { release: true, diagnostics: [] });
    assert.equal(files.has(staged), false);
    assert.deepEqual(claims, []);
});

test("an independently copied public PDF cannot authorize removing edited private bytes", async () => {
    const { job, files, claims } = fixture();
    const publicCopy = { ...facts, identity: "1:9", entryIdentity: "1:9:3" };
    const published = { path: target, original: facts, publicCopy };
    const privateEdit = { ...facts, version: "edited" };
    files.set(target, publicCopy);
    files.set(staged, privateEdit);
    assert.equal((await recoverInterrupted(job, workspace, { ...journal, published })).release, false);
    assert.equal(files.get(staged), privateEdit);
    files.set(staged, facts);
    files.set(target, { ...publicCopy, version: "truncated", size: 0 });
    assert.equal((await recoverInterrupted(job, workspace, { ...journal, published })).release, false);
    const changed = { ...publicCopy, version: "same-size corruption" };
    files.set(target, changed);
    job.publication.comparePublishedCopies = () => false;
    assert.equal((await recoverInterrupted(job, workspace, { ...journal, published })).release, false);
    assert.equal(files.get(staged), facts);
    assert.equal(files.get(target), changed);
    const repaired = { ...publicCopy, version: "restored bytes" };
    files.set(target, repaired);
    job.publication.comparePublishedCopies = (paths, proof) => {
        assert.deepEqual(paths, { staged, final: target });
        assert.deepEqual(proof, { original: facts, publicCopy: repaired });
        return true;
    };
    assert.deepEqual(await recoverInterrupted(job, workspace, { ...journal, published }), { release: true, diagnostics: [] });
    assert.equal(files.has(staged), false);
    assert.equal(files.get(target), repaired);
    assert.deepEqual(claims, []);
});

test("remounted publication still needs volume proof and matching bytes", async () => {
    const { job, files, claims } = fixture();
    const publicCopy = { ...facts, identity: "3:4", entryIdentity: "3:4:5" };
    const observed = { ...publicCopy, identity: "6:4", entryIdentity: "6:4:5" };
    const published = { path: target, original: facts, publicCopy, volumeUUID: "recorded-volume" };
    const retry = () => recoverInterrupted(job, workspace, { ...journal, published });
    assert.equal((await retry()).release, false);
    files.set(target, observed);
    job.publication.rebindPublicCopy = () => null;
    assert.equal((await retry()).release, false);
    job.publication.rebindPublicCopy = (record, actual) => {
        assert.equal(record, published);
        assert.equal(actual, observed);
        return { ...publicCopy, entryIdentity: actual.entryIdentity };
    };
    job.publication.comparePublishedCopies = () => false;
    assert.equal((await retry()).release, false);
    assert.equal(files.get(staged), facts);
    job.publication.comparePublishedCopies = (paths, proof) => {
        assert.deepEqual(paths, { staged, final: target });
        assert.deepEqual(proof, { original: facts, publicCopy: observed });
        return true;
    };
    assert.deepEqual(await retry(), { release: true, diagnostics: [] });
    assert.equal(files.has(staged), false);
    assert.equal(files.get(target), observed);
    assert.deepEqual(claims, []);
});
