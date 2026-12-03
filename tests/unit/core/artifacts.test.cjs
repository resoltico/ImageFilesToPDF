"use strict";
const { inspectModule } = require("../ports/inspect-module.cjs");
const test=require("node:test");const assert=require("node:assert/strict");
const { registerArtifact, hasRetainedArtifacts, requireValidatedArtifact, releaseArtifact } = require("../../../src/core/artifacts.js");
const { retainsArtifact } = inspectModule(require.resolve("../../../src/core/artifacts.js"), ["retainsArtifact"]);

test("ownership is registered before creation and duplicate paths cannot replace an owner",()=>{
    const owned=new Map();const artifact=registerArtifact(owned,"/pdf");
    assert.equal(owned.get("/pdf"),artifact);assert.deepEqual(artifact,{path:"/pdf",state:"building"});
    assert.throws(()=>registerArtifact(owned,"/pdf"),/already owned/u);
    assert.equal(owned.get("/pdf"),artifact);
});

test("only disposable and confirmed released states permit workspace deletion",()=>{
    const owned=new Map();assert.equal(hasRetainedArtifacts(owned),false);assert.equal(retainsArtifact(null),true);
    const artifact=registerArtifact(owned,"/pdf");
    for(const state of ["building","validating","validated","released","unknown",undefined]){
        artifact.state=state;assert.equal(hasRetainedArtifacts(owned),!["building","released"].includes(state));
    }
});

test("publication requires the registered validated record, release changes that same record",()=>{
    const owned=new Map();assert.throws(()=>requireValidatedArtifact(owned,"/pdf"),/owned validated/u);
    const artifact=registerArtifact(owned,"/pdf");assert.throws(()=>releaseArtifact(owned,"/pdf"),/owned validated/u);
    artifact.state="validated";assert.equal(requireValidatedArtifact(owned,"/pdf"),artifact);
    releaseArtifact(owned,"/pdf");assert.equal(owned.get("/pdf").state,"released");
});

test("publication confirmation requires the exact nonempty native identity and size", () => {
    const { isPublished } = require("../../../src/core/artifacts.js");
    const expected = { claimedIdentity: "1:2", claimedSize: 100 };
    assert.equal(isPublished({ identity: "1:2", size: 100 }, expected), true);
    assert.equal(isPublished({ identity: "", size: 100 }, expected), false);
    assert.equal(isPublished({ identity: "1:3", size: 100 }, expected), false);
    assert.equal(isPublished({ identity: "1:2", size: 99 }, expected), false);
});

test("candidate identity matching requires supplied facts and honours a known content version", () => {
    const { matchesArtifact } = require("../../../src/core/artifacts.js");
    const identity = { identity: "1:2", size: 100 };
    const verified = { ...identity, version: "original" };
    assert.equal(matchesArtifact(identity, null), false);
    assert.equal(matchesArtifact(verified, identity), true);
    assert.equal(matchesArtifact(verified, verified), true);
    assert.equal(matchesArtifact({ ...verified, version: "replaced" }, verified), false);
    assert.equal(matchesArtifact(identity, verified), false);
});

test("recovery goes to Downloads under the intended name, or stays in the workspace", () => {
    const { recoveryDestination } = require("../../../src/core/artifacts.js");
    assert.deepEqual(recoveryDestination("/Users/u/Downloads/", "/out/photo.pdf", "/ws/staged-0.pdf"), { kind: "downloads", path: "/Users/u/Downloads/photo.pdf" });
    assert.deepEqual(recoveryDestination(null, "/out/photo.pdf", "/ws/staged-0.pdf"), { kind: "workspace", path: "/ws/staged-0.pdf" });
});
