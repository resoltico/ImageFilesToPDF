"use strict";

const workspace = "/state/adopted";
const staged = `${workspace}/staged-0.pdf`;
const target = "/photos/out.pdf";
const facts = { identity: "previous", size: 12, version: "unchanged", entryIdentity: "1:2:3" };
const atomic = (path) => ({ path, strategy: "hard-link", parentIdentity: "1:49" });
const fallback = (path) => ({ path, strategy: "exclusive-create", parentIdentity: "1:49:3", volume: null });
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

module.exports = { workspace, staged, target, facts, atomic, fallback, journal, fixture };
