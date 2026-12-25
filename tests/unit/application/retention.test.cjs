"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { retainCandidate, clearRetention, releaseOwnedArtifact } = require("../../../src/application/workspace.js");
const { registerArtifact } = require("../../../src/core/artifacts.js");

function fixture() {
    const events = [], files = new Map();
    const workspace = "/owned/run";
    const marker = `${workspace}/retain`;
    const artifacts = new Map();
    const storage = {
        hasPendingStaging: () => false,
        entries(path) {
            assert.equal(path, workspace);
            return [...files.keys()].map((file) => file.slice(workspace.length + 1));
        },
        write(path, text) { events.push(["write", path, text]); files.set(path, text); },
        remove(path) { events.push(["remove", path]); assert.ok(files.delete(path)); }
    };
    return { job: { workspace, artifacts, storage }, marker, files, events };
}

test("each retained candidate gets its own record until it is released", () => {
    const { job, marker, files, events } = fixture();
    clearRetention(job);
    const first = registerArtifact(job.artifacts, "/owned/run/staged-0.pdf");
    const second = registerArtifact(job.artifacts, "/owned/run/staged-1.pdf");
    first.state = "validating";
    second.state = "validated";
    retainCandidate(job, first.path, "/out/result.pdf", 2);
    const record = JSON.stringify({ version: 9, file: "staged-0.pdf", intended: "/out/result.pdf",
        pages: 2, claim: null, staging: [], validationPending: true });
    assert.deepEqual(events, [["write", marker, record]]);
    retainCandidate(job, second.path, "/out/next.pdf", 1);
    const secondMarker = `${job.workspace}/retain-staged-1.pdf`;
    assert.ok(files.has(secondMarker));
    first.state = "validated";
    releaseOwnedArtifact(job, first.path);
    assert.equal(first.state, "released");
    assert.equal(files.has(marker), false);
    assert.ok(files.has(secondMarker));
    releaseOwnedArtifact(job, second.path);
    assert.equal(second.state, "released");
    assert.deepEqual(events.filter(([action]) => action === "remove"), [["remove", marker], ["remove", secondMarker]]);
});

test("a failed retention-marker removal keeps the path, cause and cleanup wording", () => {
    const { job, marker, files } = fixture();
    retainCandidate(job, "/owned/run/staged-0.pdf", "/out/result.pdf", 1);
    const denied = new Error("Permission denied");
    job.storage.remove = (path) => { assert.equal(path, marker); throw denied; };
    assert.throws(() => clearRetention(job), (failure) => {
        assert.equal(failure.cause, denied);
        assert.deepEqual(failure.issues, [{
            code: "cleanup", stage: "cleanup", params: {}, message: "The workspace retention marker could not be cleared.",
            diagnostic: { path: "/owned/run" }
        }]);
        return true;
    });
    assert.ok(files.has(marker));
});

test("clearing recovery records leaves other workspace files alone", () => {
    const { job, files, events } = fixture();
    const prefix = job.workspace;
    const records = ["retain", "retain-staged-19.pdf"];
    const unrelated = ["note", "copy-retain-staged-19.pdf", "retain-staged-19.pdf.bak", "retain-staged-none.pdf"];
    for (const name of [...records, ...unrelated]) { files.set(`${prefix}/${name}`, "fixture"); }
    clearRetention(job);
    assert.deepEqual(events, records.map((name) => ["remove", `${prefix}/${name}`]));
    assert.deepEqual([...files.keys()], unrelated.map((name) => `${prefix}/${name}`));
});
