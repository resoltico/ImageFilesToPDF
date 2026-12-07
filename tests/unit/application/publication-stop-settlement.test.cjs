"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { publishPdf } = require("../../../src/application/publish.js");
const { UserCanceled } = require("../../../src/core/errors.js");
const { fixture, staged, target } = require("../ports/publication-fixture.cjs");
const { inspectModule } = require("../ports/inspect-module.cjs");

test("a Stop while trying Downloads discards this run's unsaved PDF", async () => {
    const { job, app } = fixture();
    const discarded = [];
    job.storage.rememberDiscarded = () => discarded.push("discarded");
    job.publication.link = (from, to) => {
        if (to === target) { return { state: "denied" }; }
        throw new UserCanceled();
    };
    await assert.rejects(() => publishPdf(job, staged, target), (error) => {
        assert.ok(error instanceof UserCanceled);
        assert.equal(Object.hasOwn(error, "recovery"), false);
        return true;
    });
    assert.equal(app.files.has(staged), false);
    assert.equal(job.artifacts.get(staged).state, "released");
    assert.deepEqual(discarded, ["discarded"]);
});

test("Stop during Downloads cannot treat an unrelated matching destination as saved", async () => {
    const { job, app } = fixture();
    const match = app.publication.facts(staged);
    app.files.set(target, match);
    job.publication.link = (from, to) => {
        if (to === target) { return { state: "denied" }; }
        throw new UserCanceled();
    };
    await assert.rejects(() => publishPdf(job, staged, target), UserCanceled);
    assert.deepEqual(app.files.get(target), match);
    assert.equal(app.files.has(staged), false);
});

test("Stop adds only cleanup issues from this publication", async () => {
    const { job } = fixture();
    const earlier = { code: "cleanup", stage: "cleanup", message: "Earlier cleanup issue." };
    const current = { code: "cleanup", stage: "cleanup", message: "Current cleanup issue." };
    job.cleanupIssues.push(earlier);
    job.progress.phase = () => { throw new UserCanceled(); };
    job.operations.removeFile = () => ({ state: "failed", issue: current });
    await assert.rejects(() => publishPdf(job, staged, target), (error) => {
        assert.deepEqual(error.issues.map(({ message }) => message), ["Stopped.", "Current cleanup issue."]);
        return true;
    });
});

test("Stop closes destination staging before removing the private PDF", async () => {
    const { job, app } = fixture();
    const events = [];
    job.publication.link = () => ({ state: "cross-device" });
    job.operations.copyBeside = () => { throw new UserCanceled(); };
    job.operations.closeStaging = () => { events.push("close staging"); return []; };
    const remove = job.operations.removeFile;
    job.operations.removeFile = (file) => { events.push("remove private"); return remove(file); };
    await assert.rejects(() => publishPdf(job, staged, target), UserCanceled);
    assert.equal(app.files.has(staged), false);
    assert.equal(job.artifacts.get(staged).state, "released");
    assert.deepEqual(events, ["close staging", "remove private"]);
});

test("a failed private removal keeps ownership and reports cleanup on Stop", async () => {
    const { job, app } = fixture();
    const cleanup = { code: "cleanup", stage: "cleanup", message: "Could not remove the PDF." };
    job.progress.phase = () => { throw new UserCanceled(); };
    job.operations.removeFile = () => ({ state: "failed", issue: cleanup });
    await assert.rejects(() => publishPdf(job, staged, target), (error) => {
        assert.deepEqual(error.issues.map(({ code }) => code), ["canceled", "cleanup"]);
        return true;
    });
    assert.equal(app.files.has(staged), true);
    assert.equal(job.artifacts.get(staged).state, "validated");
});

test("Stop during fallback cannot adopt an unrelated matching destination entry", async () => {
    const { job, app } = fixture();
    const match = app.publication.facts(staged);
    app.files.set(target, match);
    job.publication.link = () => ({ state: "unsupported" });
    job.publication.rename = undefined;
    job.operations.openStaging = () => false;
    job.publication.exclusiveCreate = () => { throw new UserCanceled(); };
    await assert.rejects(() => publishPdf(job, staged, target), UserCanceled);
    assert.deepEqual(app.files.get(target), match);
    assert.equal(app.files.has(staged), false);
});

test("confirmed independent copies can be settled while Stop is latched", async () => {
    const { job, app } = fixture();
    const { facts } = job.publication;
    job.publication.link = () => ({ state: "unsupported" });
    job.publication.rename = undefined;
    job.publication.exclusiveCreate = (from, to, { rememberClaim }) => {
        assert.equal(from, staged);
        rememberClaim({ path: to, strategy: "exclusive-create", parentIdentity: "1:49:3", volume: null });
        const claimed = { ...facts(from), identity: "independent" };
        app.files.set(to, claimed);
        return { state: "created", strategy: "exclusive-create", claimed, actual: to };
    };
    job.publication.comparePublishedCopies = ({ final }, observations, checkpoint) => {
        assert.equal(final, target);
        assert.equal(observations.publicCopy.identity, "independent");
        checkpoint();
        return true;
    };
    job.operations.checkpoint = () => { throw new UserCanceled(); };
    assert.equal((await publishPdf(job, staged, target)).path, target);
    assert.equal(app.files.has(staged), false);
});

test("a Stop with explicitly unavailable recovery remains a failed document", () => {
    const { documentFailure } = inspectModule(require.resolve("../../../src/application/documents.js"), ["documentFailure"]);
    const record = { state: "validated", issues: [] };
    documentFailure({ record, stage: "publication" }, new UserCanceled({ recovery: null }));
    assert.equal(record.state, "failed");
    assert.equal(record.fatal, true);
    assert.equal(Object.hasOwn(record, "recovery"), false);
});

