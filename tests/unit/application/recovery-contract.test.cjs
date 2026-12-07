"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { keep } = require("../../../src/application/recovery.js");
const { requireOriginal, confirmClaim } = require("../../../src/application/publication-name.js");
const { OperationError, UserCanceled } = require("../../../src/core/errors.js");

const staged = "/private/staged-0.pdf";
const destination = "/output/photo.pdf";
const download = "/downloads/photo.pdf";
const original = { identity: "device:inode", size: 128 };
const publicationIssue = {
    code: "publication", stage: "publication", params: {}, message: "The PDF could not be saved to its requested destination.",
    diagnostic: ["Destination denied."]
};

function recoveryPort(options = {}) {
    const files = new Map([[staged, original]]);
    const events = [];
    const artifact = { path: staged, state: "validated" };
    const job = {
        workspace: "/private", artifacts: new Map([[staged, artifact]]), destinationNames: { directoryIdentity: () => "1:49" },
        storage: { rememberClaim: () => undefined, rememberPublished: () => undefined, rememberStaging: () => undefined, hasPendingStaging: () => false, downloads: () => "/downloads/", entries: () => ["retain"], remove: (file) => events.push(["remove marker", file]) },
        publication: {
            comparePublishedCopies: () => true,
            facts(file) { return files.get(file) ?? { identity: "", size: -1 }; },
            link(from, to) {
                assert.equal(from, staged);
                assert.equal(to, download);
                if (options.deny) { return { state: "denied", diagnostic: { code: "EACCES" } }; }
                files.set(to, files.get(from));
                return { state: "created" };
            },
            actualPath(file, expected) { assert.deepEqual(expected, original); return file; }
        },
        operations: { checkpoint: () => undefined,
            removeFile(file) { events.push(["remove file", file]); files.delete(file); return { state: "removed" }; }
        }
    };
    const paths = { staged, intended: destination, original };
    return { job, paths, artifact, files, events };
}

function recoveryIssue() {
    return {
        code: "recovery", stage: "recovery", params: {}, message: "The PDF could not be recovered to Downloads.",
        diagnostic: { message: "The PDF could not be saved to its requested destination.", path: download,
            detail: { code: "EACCES", state: "denied" } }
    };
}

test("Stop during Downloads staging reports cleanup without inventing a recovered path", async () => {
    const { job, paths, files } = recoveryPort();
    const area = { directory: "/downloads/stage", file: "/downloads/stage/ready.pdf" };
    const cleanup = { code: "cleanup", stage: "cleanup", message: "Could not remove staging." };
    job.publication.link = () => ({ state: "cross-device" });
    job.operations.stagingArea = () => area;
    job.operations.openStaging = () => true;
    job.operations.copyBeside = () => { throw new UserCanceled(); };
    job.operations.closeStaging = () => [cleanup];
    await assert.rejects(() => keep(job, paths, { reasons: ["Destination denied."] }), (error) => {
        assert.deepEqual(error.issues.map(({ code, stage }) => [code, stage]), [["canceled", "recovery"], ["cleanup", "cleanup"]]);
        assert.equal(Object.hasOwn(error, "recovery"), false);
        return true;
    });
    assert.equal(files.has(staged), true);
});

test("Stop during Downloads staging without cleanup faults remains a plain cancellation", async () => {
    const { job, paths, files } = recoveryPort();
    const stopped = new UserCanceled();
    job.publication.link = () => ({ state: "cross-device" });
    job.operations.stagingArea = () => ({ directory: "/downloads/stage", file: "/downloads/stage/ready.pdf" });
    job.operations.openStaging = () => true;
    job.operations.copyBeside = () => { throw stopped; };
    job.operations.closeStaging = () => [];
    await assert.rejects(() => keep(job, paths, { reasons: ["Destination denied."] }), stopped);
    assert.equal(files.has(staged), true);
});

test("a verified Downloads claim releases the original and reports only the requested destination failure", async () => {
    const { job, paths, artifact, files, events } = recoveryPort();
    job.publication.comparePublishedCopies = () => assert.fail("A confirmed hard link needs no duplicate reads.");
    const error = (await keep(job, paths, { reasons: ["Destination denied."] }));
    assert.equal(error.recovery, download);
    assert.deepEqual(error.issues, [publicationIssue]);
    assert.equal(artifact.state, "released");
    assert.equal(files.has(staged), false);
    assert.deepEqual(files.get(download), original);
    assert.deepEqual(events, [["remove file", staged], ["remove marker", "/private/retain"]]);
});

test("when Downloads refuses the claim, the verified original gains no second public name", async () => {
    const { job, paths, artifact, files, events } = recoveryPort({ deny: true });
    const error = (await keep(job, paths, { reasons: ["Destination denied."] }));
    assert.equal(error.recovery, staged);
    assert.deepEqual(error.issues, [publicationIssue, recoveryIssue()]);
    assert.equal(artifact.state, "validated");
    assert.deepEqual([...files.keys()], [staged]);
    assert.deepEqual(events, []);
});

test("an original missing after recovery cannot be reported as a trustworthy location", async () => {
    const { job, paths, files } = recoveryPort({ deny: true });
    const { facts } = job.publication;
    let reads = 0;
    job.publication.facts = (file) => {
        reads += Number(file === staged);
        if (file === staged && reads === 4) { files.delete(staged); }
        return facts(file);
    };
    await assert.rejects(() => keep(job, paths, { reasons: ["Destination denied."] }), (error) => {
        assert.equal(error.recovery, null);
        assert.equal(error.issues[0].stage, "publication");
        assert.match(error.message, /no trustworthy recovery path/u);
        return true;
    });
});

test("original verification rejects size as well as identity mismatch", () => {
    const changed = { ...original, size: 90 };
    assert.throws(() => requireOriginal({ facts: () => changed }, { staged, expected: original, cause: null }),
        (error) => error.recovery === null && error.issues[0].diagnostic.observed === changed);
});

test("a lost stored-name acknowledgement preserves secondary cleanup issues and the verified original", () => {
    const cleanup = { code: "cleanup", stage: "cleanup", message: "Closing the directory failed." };
    const refusal = new OperationError("The exact entry was unavailable.", { issues: [
        { code: "operation", stage: "publication", message: "The exact entry was unavailable." }, cleanup
    ] });
    const operations = { facts: () => original, actualPath() { throw refusal; } };
    assert.throws(() => confirmClaim({ job: { publication: operations }, paths: { staged, final: destination }, facts: original, claimed: original }), (error) => {
        assert.equal(error.recovery, staged);
        assert.equal(error.cause, refusal);
        assert.equal(error.issues.length, 2);
        assert.equal(error.issues[0].stage, "publication");
        assert.equal(error.issues[0].code, "publication-uncertain");
        assert.equal(error.issues[0].diagnostic.folder, "/output/");
        assert.equal(error.issues[1], cleanup);
        return true;
    });
});

test("a Downloads lookup fault leaves a verified original and a run-specific recovery diagnostic", async () => {
    const { job, paths, artifact } = recoveryPort();
    const lookup = new TypeError("Downloads lookup failed.");
    Object.defineProperty(job.storage, "downloads", { get() { throw lookup; } });
    const failure = (await keep(job, paths, { reasons: ["Destination denied."] }));
    assert.equal(artifact.state, "validated");
    assert.equal(failure.recovery, staged);
    assert.deepEqual(failure.issues.map(({ code, stage }) => [code, stage]), [["publication", "publication"], ["fault", "recovery"]]);
    assert.deepEqual(failure.issues[1].diagnostic, { message: "Downloads lookup failed.", path: undefined, detail: undefined });
});

test("a failed recovery marker release leaves the verified Downloads PDF and reports the cleanup stage", async () => {
    const { job, paths, files } = recoveryPort();
    job.storage.remove = () => { throw new Error("Marker removal was denied."); };
    const failure = (await keep(job, paths, { reasons: ["Destination denied."] }));
    assert.equal(failure.recovery, download);
    assert.deepEqual(files.get(download), original);
    assert.deepEqual(failure.issues.map(({ code, stage }) => [code, stage]), [["publication", "publication"], ["cleanup", "cleanup"]]);
});

test("without Downloads, recovery reports the verified private PDF without a Downloads failure", async () => {
    const { job, paths, artifact, files, events } = recoveryPort();
    job.storage.downloads = () => null;
    job.publication.link = () => { throw new Error("No recovery folder was available."); };
    const error = await keep(job, paths, { reasons: ["Destination denied."] });
    assert.equal(artifact.state, "validated");
    assert.deepEqual(files.get(staged), original);
    assert.equal(error.recovery, staged);
    assert.deepEqual(error.issues, [publicationIssue]);
    assert.deepEqual(events, []);
});

test("a throw during private cleanup still reports the already confirmed Downloads PDF", async () => {
    const { job, files } = recoveryPort();
    job.operations.removeFile = () => { throw new Error("Could not release the private copy."); };
    const failure = await keep(job, { staged, intended: destination, original }, { reasons: ["Destination denied."] });
    assert.equal(failure.recovery, download);
    assert.deepEqual(files.get(staged), original);
    assert.deepEqual(files.get(download), original);
    assert.ok(failure.issues.some(({ stage, message }) => stage === "cleanup" && message === "Could not release the private copy."));
});

test("a real Downloads hard link remains authoritative if closing the claim removes the private name", async () => {
    const { mkdtempDisposableSync, mkdirSync, writeFileSync, readFileSync, unlinkSync, linkSync, statSync } = require("node:fs");
    const { tmpdir } = require("node:os");
    const { join } = require("node:path");
    using work = mkdtempDisposableSync(join(tmpdir(), "iftp-closed-claim-"));
    const output = join(work.path, "downloads");
    mkdirSync(output);
    const privatePath = join(work.path, "staged.pdf");
    const recovered = join(output, "photo.pdf");
    const bytes = "%PDF-1.7\nSynthetic publication fixture.\n";
    writeFileSync(privatePath, bytes);
    const facts = (file) => {
        const stat = statSync(file, { throwIfNoEntry: false });
        return stat ? { identity: `${stat.dev}:${stat.ino}`, size: stat.size } : { identity: "", size: 0 };
    };
    const expected = facts(privatePath);
    const events = [];
    const { job, artifact } = recoveryPort();
    job.artifacts = new Map([[privatePath, { ...artifact, path: privatePath }]]);
    job.storage.downloads = () => `${output}/`;
    job.publication = {
        facts,
        link(from, to) {
            linkSync(from, to);
            events.push("linked");
            return { state: "created", close() { events.push("closed"); unlinkSync(from); } };
        },
        actualPath(file, claimed) {
            assert.deepEqual(facts(file), claimed);
            events.push("confirmed");
            return file;
        }
    };
    job.operations.removeFile = () => assert.fail("An unverified private name must not be removed.");
    const failure = await keep(job, { staged: privatePath, intended: destination, original: expected }, { reasons: ["Destination denied."] });
    assert.deepEqual(events, ["linked", "confirmed", "closed"]);
    assert.equal(failure.recovery, recovered);
    assert.equal(readFileSync(recovered, "utf8"), bytes);
    assert.equal(job.artifacts.get(privatePath).state, "validated");
    assert.deepEqual(failure.issues.map(({ stage }) => stage), ["publication", "cleanup"]);
    assert.equal(failure.issues[1].diagnostic.path, privatePath);
});

test("cross-volume recovery preserves a confirmed Downloads path and includes staging cleanup issues", async () => {
    const { job, paths, files } = recoveryPort();
    const copied = { identity: "different-volume:inode", size: original.size };
    const area = { directory: "/downloads/.stage", file: "/downloads/.stage/ready.pdf" };
    const issue = { code: "cleanup", stage: "cleanup", message: "A staging directory could not be removed." };
    let cleanups = 0;
    job.publication.link = (from, to) => {
        if (from === staged) { return { state: "cross-device" }; }
        assert.equal(from, area.file);
        files.set(to, copied);
        return { state: "created" };
    };
    job.publication.actualPath = (file, expected) => {
        assert.deepEqual(expected, copied);
        return file;
    };
    Object.assign(job.operations, {
        stagingArea: () => area, openStaging: () => true,
        checkpoint: () => undefined,
        copyBeside(from, to, checkpoint) {
            checkpoint();
            assert.equal(from, staged);
            files.set(to, copied);
            return copied;
        },
        closeStaging() { cleanups += 1; return [issue]; }
    });
    const result = await keep(job, paths, { reasons: ["Destination denied."] });
    assert.equal(result.recovery, download);
    assert.deepEqual(result.issues, [publicationIssue, issue]);
    assert.equal(cleanups, 1);
    assert.equal(job.artifacts.get(staged).state, "validated");
    assert.ok(files.has(staged));
});


test("workspace recovery re-verifies the original after deciding Downloads is unavailable", async () => {
    const { job, paths, files, events } = recoveryPort();
    const substitute = { ...original, identity: "replacement" };
    Object.defineProperty(job.storage, "downloads", { get() {
        Promise.resolve().then(() => { files.set(staged, substitute); });
        return null;
    } });
    await assert.rejects(() => keep(job, paths, { reasons: ["Destination denied."] }), (error) => {
        assert.equal(error.recovery, null);
        assert.deepEqual(error.issues[0].diagnostic.observed, substitute);
        return true;
    });
    assert.equal(files.get(staged), substitute);
    assert.deepEqual(events, []);
});

test("a successful Downloads save leaves the live journal for unresolved earlier staging", async () => {
    const { job, paths, artifact, files, events } = recoveryPort();
    const area = { directory: "/output/.stage" };
    const cleanup = { code: "cleanup", stage: "cleanup", message: "Earlier staging is pending." };
    job.operations.closeStaging = (closing) => {
        assert.equal(closing, area);
        return [cleanup];
    };
    job.storage.rememberPublished = (file) => events.push(["published", file]);
    job.storage.hasPendingStaging = (marker) => {
        assert.equal(marker, "retain");
        assert.deepEqual(events, [["published", download], ["remove file", staged]]);
        return true;
    };
    const error = await keep(job, paths, { reasons: ["Destination denied."], staging: area });
    assert.equal(error.recovery, download);
    assert.deepEqual(error.issues, [publicationIssue, cleanup]);
    assert.deepEqual(files.get(download), original);
    assert.equal(artifact.state, "validated");
    assert.deepEqual(events, [["published", download], ["remove file", staged]]);
});

test("a confirmed public name lost before cleanup keeps the private PDF and publication record", async () => {
    const { job, paths, files, events } = recoveryPort();
    const { link } = job.publication;
    job.publication.link = (from, to) => ({
        ...link(from, to), close() { files.delete(to); }
    });
    job.storage.rememberPublished = (...proof) => events.push(proof);
    const failure = await keep(job, paths, { reasons: ["Destination denied."] });
    assert.equal(failure.recovery, download);
    assert.deepEqual(events, [[download, original, original, null]]);
    assert.equal(files.get(staged), original);
    assert.equal(files.has(download), false);
    assert.equal(failure.issues.at(-1).message, "The original PDF could not be verified and was not removed.");
});

test("the confirmed filename must still identify the published generation before private removal", async () => {
    const { job, paths, files, events } = recoveryPort();
    const generation = { ...original, entryIdentity: "1:2:3" };
    const replacement = { ...generation, entryIdentity: "1:2:4" };
    job.publication.link = (from, to) => {
        files.set(to, generation);
        return { state: "created", close() { files.set(to, replacement); } };
    };
    const failure = await keep(job, paths, { reasons: ["Destination denied."] });
    assert.equal(failure.recovery, download);
    const cleanup = failure.issues.at(-1);
    assert.equal(cleanup.code, "operation");
    assert.equal(cleanup.stage, "cleanup");
    assert.equal(cleanup.message, "The original PDF could not be verified and was not removed.");
    const { path, expected, observed } = cleanup.diagnostic;
    assert.deepEqual({ path, expected, observed }, { path: download, expected: generation, observed: replacement });
    assert.deepEqual(events, []);
    assert.equal(files.get(staged), original);
    assert.equal(files.get(download), replacement);
});

test("confirmation carries volume evidence from the owned staging file", () => {
    const area = { volume: { uuid: "destination volume" }, fileIdentity: "1:2:3" };
    const observed = { ...original, entryIdentity: area.fileIdentity };
    const context = {
        job: {
            publication: { facts: () => observed, actualPath: () => destination },
            operations: { confirmedStagingVolume(stage, path, facts) {
                assert.equal(stage, area);
                assert.equal(path, destination);
                assert.equal(facts, observed);
                return area.volume.uuid;
            } }
        },
        paths: { staged, final: destination },
        area,
        facts: original,
        claimed: observed
    };
    confirmClaim(context, observed);
    assert.equal(context.volumeUUID, area.volume.uuid);
    assert.equal(context.confirmed, observed);
});
