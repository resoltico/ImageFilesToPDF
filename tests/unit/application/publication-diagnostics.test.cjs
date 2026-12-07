"use strict";

/*
 * What a failed or unconfirmed publication records, and where.
 */

const assert = require("node:assert/strict");
const test = require("node:test");
const { publishPdf } = require("../../../src/application/publish.js");
const { message } = require("../../../src/core/messages.js");
const { IssueError, OperationError, UserCanceled } = require("../../../src/core/errors.js");
const { fixture, staged, target } = require("../ports/publication-fixture.cjs");

const DOWNLOADS = "/Downloads/result.pdf";

function linking(app, decide) {
    const { link } = app.publication;
    app.publication.link = (from, to) => decide(from, to) ?? link(from, to);
}

test("an original that cannot be measured is refused against its validation proof", async () => {
    const { app, job } = fixture();
    app.publication.facts = () => { throw new Error("stat failed"); };
    await assert.rejects(() => publishPdf(job, staged, target), (error) => {
        assert.equal(error.message, message("publicationOriginalUnknown"));
        assert.deepEqual(error.issues[0].diagnostic.expected, job.artifacts.get(staged).verified);
        return true;
    });
});

test("a destination failure without a diagnostic message reports the error's text", async () => {
    const { app, job } = fixture();
    linking(app, (from, to) => { if (to === target) { throw new IssueError("denied", { issues: [{ code: "operation", stage: "publication", params: {}, message: "denied" }] }); } });
    await assert.rejects(() => publishPdf(job, staged, target), (error) => {
        assert.equal(error.issues[0].diagnostic.message, "denied");
        return true;
    });
});

test("a destination that fails while the original changes names the staging folder", async () => {
    const { app, job } = fixture();
    linking(app, (from, to) => {
        if (from === staged) { return { state: "cross-device" }; }
        if (to === target) { app.files.set(staged, { identity: "changed", size: 1024 }); throw new Error("denied"); }
        return undefined;
    });
    await assert.rejects(() => publishPdf(job, staged, target), (error) => {
        assert.match(error.issues[0].diagnostic.candidate.folder, /^\/out\//u);
        return true;
    });
});

test("a Downloads recovery's cleanup issue is reported once", async () => {
    const { app, job } = fixture({ faults: { removeFile: (path) => (path === staged ? new Error("busy") : undefined) } });
    linking(app, (from, to) => { if (to === target) { throw new Error("denied"); } });
    await assert.rejects(() => publishPdf(job, staged, target), (error) => {
        assert.equal(error.recovery, DOWNLOADS);
        assert.equal(error.issues.filter((issue) => issue.diagnostic?.path === staged && issue.diagnostic?.message === "busy").length, 1);
        return true;
    });
});

test("a Downloads recovery that fails is a recovery-stage issue", async () => {
    const { app, job } = fixture();
    linking(app, () => { throw new Error("denied"); });
    await assert.rejects(() => publishPdf(job, staged, target), (error) => {
        const recovery = error.issues.find((issue) => issue.message === message("downloadsRecoveryFailed"));
        assert.equal(recovery.stage, "recovery");
        return true;
    });
});

test("an unconfirmed Downloads claim names the path and the claim", async () => {
    const { app, job } = fixture();
    linking(app, (from, to) => { if (to === target) { throw new Error("denied"); } });
    const { facts } = app.publication;
    app.publication.facts = (path) => (path === DOWNLOADS ? { identity: "someone else", size: 3 } : facts(path));
    await assert.rejects(() => publishPdf(job, staged, target), (error) => {
        assert.equal(error.issues[0].diagnostic.path, DOWNLOADS);
        assert.equal(error.issues[0].diagnostic.claimed.size, 1024);
        return true;
    });
});

test("an unconfirmed destination claim names the claim at the publication stage", async () => {
    const { app, job } = fixture();
    const { facts } = app.publication;
    app.publication.facts = (path) => (path === target ? { identity: "someone else", size: 3 } : facts(path));
    await assert.rejects(() => publishPdf(job, staged, target), (error) => {
        const [issue] = error.issues;
        assert.deepEqual([issue.stage, issue.diagnostic.path, issue.diagnostic.claimed.size], ["publication", target, 1024]);
        return true;
    });
});

test("an unconfirmed claim while the original changed names the claim as the candidate", async () => {
    const { app, job } = fixture();
    const { facts } = app.publication;
    app.publication.facts = (path) => {
        if (path === target) { app.files.set(staged, { identity: "changed", size: 1024 }); return { identity: "someone else", size: 3 }; }
        return facts(path);
    };
    await assert.rejects(() => publishPdf(job, staged, target), (error) => {
        const { candidate, ...observed } = error.issues[0].diagnostic;
        assert.deepEqual([candidate.path, candidate.size], [target, 1024]);
        assert.equal(Object.hasOwn(observed, "detail"), false);
        return true;
    });
});

test("only a cancelled cleanup asks the run to stop", async () => {
    const { app, job } = fixture({ faults: { removeFile: (path) => (path === staged ? new Error("busy") : undefined) } });
    let stops = 0;
    job.progress.requestStop = () => { stops += 1; };
    const saved = await publishPdf(job, staged, target);
    assert.equal(saved.state, "saved");
    assert.equal(stops, 0);
    assert.ok(app.events.some(([event]) => event === "removeFile"));
});

test("a release that fails after confirmation is a cleanup issue of a saved PDF", async () => {
    const { app, job } = fixture();
    linking(app, (from, to) => { if (to === target) { job.artifacts.delete(staged); } });
    const saved = await publishPdf(job, staged, target);
    assert.equal(saved.state, "saved");
    assert.ok(saved.issues.some((issue) => issue.stage === "cleanup"), JSON.stringify(saved.issues));
});

test("a stored name that cannot be read back, even as nothing, keeps the original", async () => {
    const { app, job } = fixture();
    // eslint-disable-next-line no-throw-literal -- A host bridge can throw undefined; the claim must still be kept.
    app.publication.actualPath = () => { throw undefined; };
    await assert.rejects(() => publishPdf(job, staged, target), (error) => {
        assert.ok(error instanceof IssueError);
        assert.equal(error.message, message("publicationNameUnverifiedAndOriginalKept"));
        return true;
    });
});

test("an original measured as empty reports both the verification proof and the current measurement", async () => {
    const { app, job } = fixture();
    app.publication.facts = () => ({ identity: "", size: 0 });
    await assert.rejects(() => publishPdf(job, staged, target), (error) => {
        assert.deepEqual(error.issues[0].diagnostic, {
            path: staged, expected: job.artifacts.get(staged).verified, observed: { identity: "", size: 0 }
        });
        return true;
    });
});

test("a release that fails after a Downloads recovery is a cleanup issue", async () => {
    const { app, job } = fixture();
    linking(app, (from, to) => { if (to === target) { job.artifacts.delete(staged); throw new Error("denied"); } });
    await assert.rejects(() => publishPdf(job, staged, target), (error) => {
        assert.equal(error.recovery, DOWNLOADS);
        assert.ok(error.issues.some((issue) => issue.stage === "cleanup"), JSON.stringify(error.issues));
        return true;
    });
});

test("a Downloads copy that fails while the original changes names its staging folder", async () => {
    const { app, job } = fixture();
    linking(app, (from, to) => {
        if (to === target) { throw new Error("denied"); }
        if (from === staged && to === DOWNLOADS) { return { state: "cross-device" }; }
        if (to === DOWNLOADS) { app.files.set(staged, { identity: "changed", size: 1024 }); throw new Error("denied too"); }
        return undefined;
    });
    await assert.rejects(() => publishPdf(job, staged, target), (error) => {
        assert.match(error.issues[0].diagnostic.candidate.folder, /^\/Downloads\//u);
        return true;
    });
});

test("work committed at a native Stop stays saved even if latching Stop fails", async () => {
    const { app, job } = fixture();
    const { link } = app.publication;
    app.publication.link = (from, to) => {
        assert.equal(to, target);
        assert.equal(link(from, to).state, "created");
        throw new UserCanceled();
    };
    const stored = "/out/Result.pdf";
    app.publication.actualPath = (file) => {
        assert.equal(file, target);
        app.files.set(stored, app.files.get(file));
        return stored;
    };
    job.progress.requestStop = () => { throw new Error("Stop observer failed."); };
    const saved = await publishPdf(job, staged, target);
    assert.equal(saved.path, stored);
    assert.ok(app.files.has(stored));
    assert.deepEqual(saved.issues.map(({ stage, message: detail }) => [stage, detail]), [["cleanup", "Stop observer failed."]]);
});

function stoppedDocument(original) {
    const { fixture: documentFixture } = require("./fixture-documents.cjs");
    const sample = documentFixture(2, { mode: "separate" });
    const { app, job } = fixture();
    const { facts } = app.publication;
    const privatePath = "/work/0.pdf";
    const denied = Object.assign(new Error("Destination observation denied."), { code: "EACCES" });
    app.files.set(privatePath, facts(staged));
    job.artifacts = sample.artifacts;
    sample.plans[0].destination = target;
    sample.ports.validate = (file) => ({ ...job.publication.facts(file) });
    sample.ports.publish = (file, output) => publishPdf(job, file, output);
    const observations = [];
    let stopping = false;
    job.progress.phase = () => {
        stopping = true;
        if (original === "missing") { app.files.delete(privatePath); }
        throw new UserCanceled();
    };
    app.publication.facts = (file) => {
        observations.push(file);
        if (file === target) { throw denied; }
        if (stopping && original === "unreadable") { throw new Error("Private observation denied."); }
        return facts(file);
    };
    app.publication.link = () => assert.fail("Stop before a claim must not write another output.");
    return { sample, privatePath, observations };
}

for (const original of ["present", "missing", "unreadable"]) {
    test(`Stop before claim verifies only the private original (${original})`, async () => {
        const { executeDocuments } = require("../../../src/application/documents.js");
        const { sample, privatePath, observations } = stoppedDocument(original);
        const [record, next] = await executeDocuments(sample.ports, sample.plans);
        assert.deepEqual(observations, [privatePath, privatePath, privatePath]);
        assert.ok(record.issues.some(({ code }) => code === "canceled"));
        assert.ok(!observations.includes(target));
        assert.equal(next.state, "not-started");
        if (original === "present") {
            assert.equal(record.state, "canceled");
            assert.equal(Object.hasOwn(record, "recovery"), false);
        } else {
            assert.equal(record.state, "failed");
            assert.equal(record.fatal, true);
            assert.equal(Object.hasOwn(record, "recovery"), false);
            assert.ok(record.issues.some(({ message: detail }) => /no trustworthy recovery path/u.test(detail)));
        }
    });
}

test("an absent destination after Stop preserves the cancellation when the original was also lost", async () => {
    const { app, job } = fixture();
    const { facts } = app.publication;
    let reads = 0;
    app.publication.facts = (file) => { if (file === staged) { reads += 1; } return facts(file); };
    job.progress.phase = () => { app.files.delete(staged); throw new UserCanceled(); };
    await assert.rejects(() => publishPdf(job, staged, target), (error) => {
        assert.equal(error.recovery, null);
        assert.match(error.message, /no trustworthy recovery path/u);
        assert.ok(error.issues.some(({ code }) => code === "canceled"));
        return true;
    });
    assert.equal(reads, 2);
});

test("Stop at the saving checkpoint cannot claim a pre-existing hard link", async () => {
    const { app, job } = fixture();
    const { facts } = app.publication;
    app.files.set(target, facts(staged));
    job.storage.downloads = () => null;
    job.progress.phase = () => { throw new UserCanceled(); };
    app.publication.link = () => assert.fail("The checkpoint stopped before the claim.");
    app.publication.actualPath = () => assert.fail("The pre-existing link was never claimed.");
    await assert.rejects(() => publishPdf(job, staged, target), (error) => {
        assert.equal(Object.hasOwn(error, "recovery"), false);
        assert.ok(error.issues.some(({ code }) => code === "canceled"));
        return true;
    });
    assert.ok(app.files.has(target));
    assert.equal(app.files.has(staged), false);
});

test("a new checkpoint after a collision cannot claim a matching pre-existing link", async () => {
    const { app, job } = fixture();
    const { facts } = app.publication;
    const next = "/out/result 2.pdf";
    app.files.set(next, facts(staged));
    job.storage.downloads = () => null;
    let checkpoints = 0;
    job.progress.phase = () => {
        checkpoints += 1;
        if (checkpoints === 2) { throw new UserCanceled(); }
    };
    job.publication.link = (file, output) => {
        assert.equal(output, target);
        return { state: "exists" };
    };
    let nameLookups = 0;
    app.publication.actualPath = () => { nameLookups += 1; return next; };
    await assert.rejects(() => publishPdf(job, staged, target), (error) => error instanceof UserCanceled && !Object.hasOwn(error, "recovery"));
    assert.equal(checkpoints, 2);
    assert.equal(nameLookups, 0);
});

test("a missing destination observation after a native Stop discards the private copy", async () => {
    const { app, job } = fixture();
    const { facts } = app.publication;
    job.publication.link = (file, output) => {
        if (output === target) { throw new UserCanceled(); }
        assert.equal(output, DOWNLOADS);
        throw new OperationError("Downloads refused the claim.");
    };
    app.publication.facts = (file) => file === target ? null : facts(file);
    await assert.rejects(() => publishPdf(job, staged, target), (error) => {
        assert.equal(Object.hasOwn(error, "recovery"), false);
        assert.equal(app.files.has(staged), false);
        assert.deepEqual(error.issues.map(({ code, stage }) => [code, stage]), [["canceled", "publication"]]);
        return true;
    });
});

test("an absent private observation after Stop cannot be advertised as recovery", async () => {
    const { app, job } = fixture();
    const { facts } = app.publication;
    let stopped = false;
    job.progress.phase = () => { stopped = true; throw new UserCanceled(); };
    app.publication.facts = (file) => {
        if (!stopped) { return facts(file); }
        if (file === staged) { return null; }
        // eslint-disable-next-line no-throw-literal -- A native bridge may fail without an Error object.
        throw null;
    };
    await assert.rejects(() => publishPdf(job, staged, target), (error) => {
        assert.equal(error.recovery, null);
        assert.match(error.message, /no trustworthy recovery path/u);
        assert.equal(error.issues[0].diagnostic.observed, null);
        assert.equal(error.issues[0].diagnostic.detail, undefined);
        assert.ok(error.issues.some(({ code }) => code === "canceled"));
        return true;
    });
});

test("a new fault while handling Stop preserves Stop without inferring a recovery path", async () => {
    const { executeDocuments } = require("../../../src/application/documents.js");
    const { fixture: documentFixture } = require("./fixture-documents.cjs");
    const sample = documentFixture(2, { mode: "separate" });
    const { app, job } = fixture({ faults: { copyBeside: new UserCanceled() } });
    app.files.set("/work/0.pdf", app.publication.facts(staged));
    job.artifacts = sample.artifacts;
    sample.ports.validate = (file) => ({ ...job.publication.facts(file) });
    sample.ports.publish = (file, output) => publishPdf(job, file, output);
    app.publication.link = () => ({ state: "cross-device" });
    const prototype = Object.assign(new Error("Staging cleanup failed unexpectedly."), { recovery: "/unverified.pdf" });
    job.operations.closeStaging = () => { throw Object.create(prototype); };
    const [record, next] = await executeDocuments(sample.ports, sample.plans);
    assert.equal(record.state, "failed");
    assert.equal(next.state, "not-started");
    assert.equal(Object.hasOwn(record, "recovery"), false);
    assert.deepEqual(record.issues.map(({ code, stage }) => [code, stage]),
        [["fault", "publication"], ["canceled", "publication"], ["fault", "publication"]]);
    assert.equal(record.issues[0].message, "Staging cleanup failed unexpectedly.");
    assert.equal(record.issues[2].message, message("publicationOriginalUnknown"));
});

test("uncertain native claim details survive even when no private recovery can be verified", () => {
    const { unconfirmedClaim } = require("../../../src/application/publication-name.js");
    const watched = { identity: "original", size: 1024 };
    const publication = { facts: () => ({ identity: "foreign", size: 1024 }) };
    const detail = { code: "EIO", message: "Readback unavailable." };
    const failure = unconfirmedClaim(publication, { staged, original: watched, path: target, claimed: watched, diagnostic: detail });
    assert.equal(failure.recovery, null);
    assert.deepEqual(failure.issues[0].diagnostic.detail, detail);
});

test("a null publication observation failure keeps the verified private original", () => {
    const { observeClaim } = require("../../../src/application/publication-name.js");
    const { app, job } = fixture();
    const original = app.publication.facts(staged);
    app.publication.facts = (file) => {
        if (file === staged) { return original; }
        // eslint-disable-next-line no-throw-literal -- A bridge may throw null.
        throw null;
    };
    assert.throws(() => observeClaim({ job, paths: { staged, final: target }, facts: original, claimed: original }), (error) => {
        assert.equal(error.recovery, staged);
        assert.deepEqual(error.issues[0].diagnostic.detail, { message: "Unknown error", code: undefined });
        return true;
    });
});

test("a cleanup issue alongside cancellation is retained once", async () => {
    const { app, job } = fixture({ faults: { copyBeside: new UserCanceled() } });
    app.publication.link = () => ({ state: "cross-device" });
    const cleanup = { code: "cleanup", stage: "cleanup", params: {}, message: "Could not remove staging." };
    job.operations.closeStaging = () => [cleanup];
    await assert.rejects(() => publishPdf(job, staged, target), (error) => {
        assert.equal(Object.hasOwn(error, "recovery"), false);
        assert.deepEqual(error.issues.map(({ code }) => code), ["canceled", "cleanup"]);
        return true;
    });
});
