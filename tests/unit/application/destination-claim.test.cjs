"use strict";

/*
 * Claiming the output name through a copy in the output folder, when the
 * workspace cannot be linked there directly.
 */

const assert = require("node:assert/strict");
const test = require("node:test");
const { claimAvailable } = require("../../../src/application/destination.js");
const { UserCanceled } = require("../../../src/core/errors.js");
const { publishPdf } = require("../../../src/application/publish.js");
const { createConversionFixture } = require("../ports/fake-conversion.cjs");
const { makeJob } = require("../ports/fake-job.cjs");

const STAGED = "/w/ready.pdf";

function crossDevice(options = {}) {
    const host = createConversionFixture({ files: [STAGED, ...(options.files ?? [])], faults: options.faults });
    const { link } = host.publication;
    host.publication.link = (from, to) => (from === STAGED ? { state: "cross-device" } : link(from, to));
    const job = makeJob(host);
    job.artifacts.set(STAGED, { path: STAGED, state: "validated", verified: { ...job.publication.facts(STAGED) } });
    return { host, job };
}

test("one copy in the output folder serves every collision attempt", async () => {
    const { host, job } = crossDevice({ files: ["/a/out.pdf"] });
    const outcome = await publishPdf(job, STAGED, "/a/out.pdf");
    assert.equal(outcome.path, "/a/out 2.pdf");
    assert.equal(host.events.filter(([event]) => event === "copyBeside").length, 1);
});

test("a replacement between staging and claim cannot become the published PDF", async () => {
    for (const change of [{ identity: "substitute" }, { size: 1023 }]) {
        const { host, job } = crossDevice();
        const target = "/a/out.pdf";
        const file = "/a/.ImageFilesToPDF-test/ready.pdf";
        const progress = job.progress.phase;
        job.progress.phase = (phase) => {
            const staged = host.files.get(file);
            if (staged) {
                host.files.set(file, { ...staged, ...change });
            }
            return progress(phase);
        };
        await assert.rejects(() => publishPdf(job, STAGED, target), /ownership could not be verified/u);
        assert.ok(!host.files.has(target));
    }
});

test("an original that changes during the copy is reported with where the copy went", async () => {
    let area = null;
    const { host, job } = crossDevice({ faults: { copyBeside: (from, to) => { area = to; host.files.set(STAGED, { identity: "changed", size: 1024 }); } } });
    await assert.rejects(() => publishPdf(job, STAGED, "/a/out.pdf"), (error) => {
        const { candidate } = error.issues[0].diagnostic;
        assert.equal(candidate.folder, area.slice(0, area.lastIndexOf("/")));
        assert.equal(candidate.size, 1024);
        assert.ok(candidate.identity);
        assert.equal(error.cause, undefined);
        return true;
    });
});

test("a copy that failed while the original changed keeps the copy's failure as the cause", async () => {
    const copyFailure = new Error("No space left on device.");
    const { host, job } = crossDevice({ faults: { copyBeside: () => { host.files.set(STAGED, { identity: "changed", size: 1024 }); return copyFailure; } } });
    await assert.rejects(() => publishPdf(job, STAGED, "/a/out.pdf"), (error) => {
        assert.match(error.cause.message, /PDF could not be copied/u);
        assert.equal(Object.keys(error.issues[0].diagnostic.candidate).filter((key) => error.issues[0].diagnostic.candidate[key] !== undefined).join(), "folder");
        return true;
    });
});

test("where nothing can be linked, collision attempts rename the one copy", async () => {
    const host = createConversionFixture({ files: [STAGED, "/card/out.pdf"] });
    const { rename } = host.publication;
    host.publication.link = () => ({ state: "unsupported" });
    host.publication.rename = (from, to) => rename(from, to);
    const job = makeJob(host);
    job.artifacts.set(STAGED, { path: STAGED, state: "validated", verified: { ...job.publication.facts(STAGED) } });
    const outcome = await publishPdf(job, STAGED, "/card/out.pdf");
    assert.equal(outcome.path, "/card/out 2.pdf");
    assert.equal(host.events.filter(([event]) => event === "copyBeside").length, 1);
});


test("the native rename has its own Stop checkpoint and verifies the source after that checkpoint", async () => {
    for (const stop of [true, false]) {
        const { host, job } = crossDevice();
        const target = "/card/out.pdf";
        const paths = { staged: STAGED, intended: target };
        const facts = job.publication.facts(STAGED);
        const context = { job, paths, facts, area: null, from: STAGED, claimed: facts };
        let observed = 0;
        job.publication.link = () => ({ state: "unsupported" });
        job.publication.rename = () => assert.fail("Unconfirmed publication cannot start a rename.");
        function checkpoint() {
            observed += 1;
            if (observed === 3) {
                if (stop) { throw new UserCanceled(); }
                const { file } = context.area;
                host.files.set(file, { ...host.files.get(file), identity: "substitute" });
            }
        }
        await assert.rejects(() => claimAvailable(context, target, checkpoint, () => undefined),
            stop ? UserCanceled : /staging file ownership could not be verified/iu);
        assert.equal(observed, 3);
        assert.equal(host.files.get(STAGED), facts);
        assert.ok(!host.files.has(target));
    }
});
