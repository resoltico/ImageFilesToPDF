"use strict";
const { basename } = require("./paths.js");

/** Owned before bytes exist; validating is retained until validation is resolved. */
function registerArtifact(artifacts, path) {
    if (artifacts.has(path)) { throw new Error("Artifact path is already owned."); }
    const artifact = { path, state: "building" };
    artifacts.set(path, artifact);
    return artifact;
}

function retainsArtifact(artifact) {
    return !artifact || !["building", "released"].includes(artifact.state);
}

function hasRetainedArtifacts(artifacts) {
    return [...artifacts.values()].some(retainsArtifact);
}

function requireValidatedArtifact(artifacts, path) {
    const artifact = artifacts.get(path);
    if (artifact?.state !== "validated") { throw new Error("Publication requires an owned validated PDF."); }
    return artifact;
}

function releaseArtifact(artifacts, path) {
    requireValidatedArtifact(artifacts, path).state = "released";
}

function matchesArtifact(observed, expected) {
    return Boolean(expected?.identity) && expected.size > 0 && observed?.identity === expected.identity &&
        observed.size === expected.size && (expected.version === undefined || observed.version === expected.version);
}

function isPublished(published, outcome) {
    return Boolean(published?.identity) && published.identity === outcome.claimedIdentity && published.size === outcome.claimedSize;
}

function recoveryDestination(downloads, intended, workspacePdf) {
    return downloads
        ? { kind: "downloads", path: downloads + basename(intended) }
        : { kind: "workspace", path: workspacePdf };
}

module.exports = { matchesArtifact, recoveryDestination, isPublished, registerArtifact, hasRetainedArtifacts, requireValidatedArtifact, releaseArtifact };
