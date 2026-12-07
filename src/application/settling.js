"use strict";
const { message } = require("../core/messages.js");

const { requireOriginal } = require("./publication-name.js");
const { releaseOwnedArtifact } = require("./workspace.js");
const { IssueError, OperationError } = require("../core/errors.js");
const { matchesArtifact } = require("../core/artifacts.js");
const { ISSUE, failureIssues } = require("../core/outcomes.js");
const { removeOwned } = require("./owned-cleanup.js");
const finishCleanup = () => undefined;

// A recorded generation can still identify a PDF after an in-place edit.
function matchesPublishedName(observed, expected) {
    return expected.entryIdentity ? observed?.entryIdentity === expected.entryIdentity : matchesArtifact(observed, expected);
}

function verifyPublishedBytes(job, paths, { original, publicCopy }, checkpoint = job.operations.checkpoint) {
    return original.identity === publicCopy.identity || (original.size === publicCopy.size &&
        job.publication.comparePublishedCopies(paths, { original, publicCopy }, checkpoint));
}

async function verifyOriginalForCleanup(job, paths, { original, publicCopy }) {
    try {
        requireOriginal(job.publication, { staged: paths.staged, expected: original, cause: null,
            candidate: { path: paths.final, identity: publicCopy.identity, size: publicCopy.size } });
        const observed = job.publication.facts(paths.final);
        if (!matchesPublishedName(observed, publicCopy) ||
            !await verifyPublishedBytes(job, paths, { original, publicCopy: observed }, finishCleanup)) {
            throw new OperationError(message("publicationOriginalRetained"), {
                diagnostic: { path: paths.final, expected: publicCopy, observed }
            });
        }
    } catch (error) {
        const wording = message("publicationOriginalRetained");
        throw new IssueError(wording, { cause: error, issues: failureIssues(error).map((issue) => ({ ...issue, stage: "cleanup", params: {}, message: wording })) });
    }
}

async function settleSaved(job, paths, outcome) {
    job.storage.rememberPublished(paths.final, outcome.original, outcome.publicCopy, outcome.volumeUUID);
    const cleanup = outcome.staging ? job.operations.closeStaging(outcome.staging) : [];
    job.cleanupIssues.push(...cleanup);
    if (cleanup.length === 0) {
        await verifyOriginalForCleanup(job, paths, outcome);
        if (removeOwned(job, paths.staged)) { releaseOwnedArtifact(job, paths.staged); }
    }
    if (job.cleanupIssues.some((issue) => issue.code === ISSUE.canceled)) { job.progress.requestStop(); }
}

module.exports = { settleSaved, verifyOriginalForCleanup, matchesPublishedName, verifyPublishedBytes };
