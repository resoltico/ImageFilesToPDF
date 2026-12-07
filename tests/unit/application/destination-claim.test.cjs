"use strict";

/*
 * Claiming the output name through a copy in the output folder, when the
 * workspace cannot be linked there directly.
 */

const assert = require("node:assert/strict");
const test = require("node:test");
const { claimAvailable } = require("../../../src/application/destination.js");
const { OperationError, UserCanceled } = require("../../../src/core/errors.js");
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
    const claims = [];
    const staging = [];
    job.storage.rememberClaim = (path, recovery) => claims.push([path, recovery]);
    job.storage.rememberStaging = (area) => staging.push(area.fileIdentity);
    const outcome = await publishPdf(job, STAGED, "/a/out.pdf");
    assert.equal(outcome.path, "/a/out 2.pdf");
    assert.deepEqual(claims, ["/a/out.pdf", "/a/out.pdf", "/a/out 2.pdf"].map((path) =>
        [{ path, strategy: "hard-link", parentIdentity: "directory" }, false]));
    assert.equal(staging.length, 1);
    assert.ok(staging[0]);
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

test("the verified direct claim publishes from the workspace after unsupported atomic claims", async () => {
    for (const withRename of [true, false]) {
        const { host, job } = crossDevice();
        const target = "/card/CAFE.pdf";
        const actual = "/card/cafe.pdf";
        job.publication.link = () => ({ state: "unsupported" });
        job.publication.rename = withRename ? () => ({ state: "unsupported" }) : undefined;
        const names = [];
        job.publication.exclusiveCreate = (from, to, { expected, checkpoint, expectedParent }) => {
            assert.equal(from, STAGED);
            names.push(to);
            assert.equal(expectedParent, null);
            checkpoint();
            assert.ok(!host.files.has("/card/.ImageFilesToPDF-test/ready.pdf"));
            if (names.length === 1) { return { state: "exists" }; }
            const claimed = { ...expected, identity: "claimed by exclusive create" };
            host.files.set(actual, claimed);
            return { state: "created", strategy: "exclusive-create", claimed, actual };
        };
        const outcome = await publishPdf(job, STAGED, target);
        assert.equal(outcome.path, actual);
        assert.deepEqual(names, [target, "/card/CAFE 2.pdf"]);
        assert.deepEqual(outcome.diagnostics, [{ kind: "publication-strategy", strategy: "exclusive-create" }]);
        assert.equal(host.events.filter(([event]) => event === "copyBeside").length, withRename ? 2 : 0);
    }
});

test("filesystem failure wording stays separate from a raw claim diagnostic", async () => {
    const { host, job } = crossDevice();
    const target = "/card/out.pdf";
    const { link } = host.publication;
    job.publication.link = (from, to) => to.startsWith("/card/") ? { state: "unsupported" } : link(from, to);
    job.publication.rename = undefined;
    job.publication.exclusiveCreate = () => ({
        state: "denied", filesystem: "no-space", diagnostic: { code: "ENOSPC", message: "Raw native ENOSPC." }
    });
    await assert.rejects(() => publishPdf(job, STAGED, target), (error) => {
        const [issue] = error.issues;
        assert.equal(issue.code, "publication");
        assert.deepEqual(issue.params, { filesystem: "no-space" });
        assert.equal(issue.message, "The destination volume has insufficient free space.");
        assert.deepEqual(issue.diagnostic, { code: "ENOSPC", message: "Raw native ENOSPC.", state: "denied" });
        return true;
    });
});

test("ordinary staging operation failures retain publication classification", async () => {
    const target = "/a/out.pdf";
    const failure = new OperationError("Cannot copy into the destination.");
    const { job } = crossDevice({
        faults: { copyBeside: (from, to) => to.startsWith("/a/") ? failure : undefined }
    });
    await assert.rejects(() => publishPdf(job, STAGED, target), (error) => {
        assert.equal(error.issues[0].code, "publication");
        assert.equal(error.issues[0].message, "The PDF could not be saved to its requested destination.");
        return true;
    });
});

test("a staging open refusal does not record an unowned copy", async () => {
    const { job } = crossDevice();
    const { openStaging } = job.operations;
    const observed = [];
    job.operations.openStaging = (area) => {
        if (area.directory.startsWith("/a/")) { throw new OperationError("Cannot create staging."); }
        return openStaging(area);
    };
    job.storage.rememberStaging = (area) => { observed.push(area); };
    await assert.rejects(() => publishPdf(job, STAGED, "/a/out.pdf"), (error) => Boolean(error.recovery));
    assert.ok(observed.every((area) => area?.directory.startsWith("/Downloads/")));
});

test("denied staging falls back to the original and only observed collisions allow numbering", async () => {
    const { host, job } = crossDevice();
    const target = "/card/out.pdf";
    const fallback = [];
    const recorded = [];
    job.storage.rememberClaim = (entry, recovery) => recorded.push([entry, recovery]);
    job.operations.openStaging = () => false;
    job.operations.copyBeside = () => assert.fail("Staging was unavailable.");
    job.publication.rename = () => assert.fail("There is no verified staging copy to rename.");
    job.publication.exclusiveCreate = (from, to, { expected, checkpoint, rememberClaim }) => {
        assert.equal(from, STAGED);
        checkpoint();
        rememberClaim({ path: to, strategy: "exclusive-create", parentIdentity: "1:49:3", volume: null });
        fallback.push(to);
        if (to === target) { return { state: "exists" }; }
        host.files.set(to, expected);
        return { state: "created", strategy: "exclusive-create", claimed: expected, actual: to };
    };
    const result = await publishPdf(job, STAGED, target);
    assert.deepEqual(fallback, [target, "/card/out 2.pdf"]);
    assert.deepEqual(recorded.filter(([entry]) => entry?.strategy === "exclusive-create"),
        fallback.map((path) => [{ path, strategy: "exclusive-create", parentIdentity: "1:49:3", volume: null }, false]));
    assert.equal(result.path, "/card/out 2.pdf");
    assert.deepEqual(result.diagnostics, [{ kind: "publication-strategy", strategy: "exclusive-create" }]);
});

test("a final refusal after denied staging preserves its cause and never retries an exact path", async () => {
    const target = "/card/out.pdf";
    for (const [result, code] of [
        [{ state: "exists" }, "output-exists"],
        [{ state: "denied", filesystem: "read-only" }, "publication"]
    ]) {
        const { job } = crossDevice();
        const facts = job.publication.facts(STAGED);
        const attempted = [];
        job.operations.openStaging = () => false;
        job.publication.exclusiveCreate = (from, to) => { attempted.push(to); return result; };
        const context = { job, paths: { staged: STAGED }, facts, area: null, from: STAGED, claimed: facts, exactFile: true };
        await assert.rejects(() => claimAvailable(context, target, () => undefined), ({ issues: [issue] }) => {
            assert.equal(issue.code, code);
            if (result.filesystem) { assert.equal(issue.message, "The destination is on a read-only volume."); }
            return true;
        });
        assert.deepEqual(attempted, [target]);
    }
});

test("an unrelated file found after a failed exclusive copy is reported once", async () => {
    const target = "/card/out.pdf";
    const { job } = crossDevice();
    const facts = job.publication.facts(STAGED);
    const left = { code: "publication", stage: "publication", message: "A file was left unchanged." };
    job.operations.openStaging = () => false;
    job.publication.exclusiveCreate = () => ({ state: "denied", filesystem: "denied", issue: left });
    const context = { job, paths: { staged: STAGED }, facts, area: null, from: STAGED, claimed: facts };
    await assert.rejects(() => claimAvailable(context, target, () => undefined), (error) => {
        assert.deepEqual(error.issues.at(-1), left);
        assert.equal(error.issues.length, 2);
        return true;
    });
});

test("the parent is checked before an atomic claim", async () => {
    const { job } = crossDevice();
    const facts = job.publication.facts(STAGED);
    job.destinationNames.directoryIdentity = () => "replaced";
    job.publication.link = () => assert.fail("A changed parent cannot receive a claim.");
    const context = { job, paths: { staged: STAGED }, facts, from: STAGED, claimed: facts, exactParent: "expected" };
    await assert.rejects(() => claimAvailable(context, "/card/out.pdf", () => undefined), /destination directory changed/iu);
});

test("the parent is checked again before an exclusive rename", async () => {
    const { job } = crossDevice();
    const facts = job.publication.facts(STAGED);
    let replaced = false;
    let links = 0;
    job.destinationNames.directoryIdentity = () => replaced ? "replaced" : "expected";
    job.publication.link = () => {
        links += 1;
        if (links === 2) { replaced = true; }
        return { state: "unsupported" };
    };
    job.publication.rename = () => assert.fail("A changed parent cannot receive a rename.");
    const context = { job, paths: { staged: STAGED }, facts, from: STAGED, claimed: facts, exactParent: "expected" };
    await assert.rejects(() => claimAvailable(context, "/card/out.pdf", () => undefined), /destination directory changed/iu);
    assert.equal(links, 2);
});

test("an exclusive rename records its strategy before the native move", async () => {
    const { job } = crossDevice();
    const facts = job.publication.facts(STAGED);
    const records = [];
    job.storage.rememberClaim = (entry, recovery) => records.push([entry, recovery]);
    job.publication.link = () => ({ state: "unsupported" });
    job.publication.rename = () => ({ state: "denied", filesystem: "denied" });
    const context = { job, paths: { staged: STAGED }, facts, from: STAGED, claimed: facts };
    await assert.rejects(() => claimAvailable(context, "/card/out.pdf", () => undefined));
    assert.deepEqual(records.at(-1), [{ path: "/card/out.pdf", strategy: "exclusive-rename", parentIdentity: "directory" }, false]);
});

test("recovery records its exclusive claim as a recovery claim", async () => {
    const { job } = crossDevice();
    const facts = job.publication.facts(STAGED);
    const recorded = [];
    job.storage.rememberClaim = (entry, recovery) => recorded.push([entry, recovery]);
    job.operations.openStaging = () => false;
    job.publication.link = () => ({ state: "unsupported" });
    job.publication.exclusiveCreate = (from, to, { rememberClaim }) => {
        rememberClaim({ path: to, strategy: "exclusive-create", parentIdentity: "1:49:3", volume: null });
        return { state: "denied", filesystem: "denied" };
    };
    const context = { job, paths: { staged: STAGED }, facts, from: STAGED, claimed: facts, recovery: true };
    await assert.rejects(() => claimAvailable(context, "/card/out.pdf", () => undefined));
    assert.deepEqual(recorded.at(-1), [{ path: "/card/out.pdf", strategy: "exclusive-create", parentIdentity: "1:49:3", volume: null }, true]);
});

test("staging copy refusal falls back from the original and keeps failed staging cleanup in the receipt", async () => {
    const { host, job } = crossDevice();
    const target = "/card/out.pdf";
    const issue = { code: "cleanup", stage: "cleanup", message: "Staging could not be removed." };
    job.operations.copyBeside = () => null;
    job.operations.closeStaging = () => [issue];
    job.storage.hasPendingStaging = () => true;
    const records = [];
    job.storage.rememberPublished = (path, unusedOriginal, unusedCopy, uuid) => records.push({ path, uuid });
    job.publication.exclusiveCreate = (from, to, { expected, checkpoint }) => {
        assert.equal(from, STAGED);
        assert.equal(to, target);
        checkpoint();
        host.files.set(to, expected);
        return { state: "created", strategy: "exclusive-create", claimed: expected, actual: to, volumeUUID: "card-volume" };
    };
    const result = await publishPdf(job, STAGED, target);
    assert.deepEqual(result.issues, [issue]);
    assert.equal(result.path, target);
    assert.deepEqual(records, [{ path: target, uuid: "card-volume" }]);
    assert.equal(job.artifacts.get(STAGED).state, "validated");
    assert.equal(host.files.has(STAGED), false);
    assert.deepEqual(result.diagnostics, [{ kind: "publication-strategy", strategy: "exclusive-create" }]);
});

test("staging copy refusal cannot authorize a claim from a changed original", async () => {
    const { host, job } = crossDevice();
    job.operations.copyBeside = () => {
        host.files.set(STAGED, { identity: "substitute", size: 1024 });
        return null;
    };
    job.publication.exclusiveCreate = () => assert.fail("A changed original must not be copied.");
    await assert.rejects(() => publishPdf(job, STAGED, "/card/out.pdf"), ({ recovery }) => recovery === null);
});
