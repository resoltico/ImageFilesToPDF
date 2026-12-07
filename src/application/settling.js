"use strict";
const { message } = require("../core/messages.js");

const { requireOriginal } = require("./publication-name.js");
const { releaseOwnedArtifact } = require("./workspace.js");
const { IssueError } = require("../core/errors.js");
const { ISSUE, failureIssues } = require("../core/outcomes.js");
const { removeOwned } = require("./owned-cleanup.js");

/*
 * What the output path holds, and letting go once that is settled.
 *
 * One question, put to the name itself, and every way an attempt can end
 * comes back to it: which file is this? Nothing here infers from absence, and
 * a measurement that could not be taken is not an answer.
 */

/*
 * The PDF is at the output path, or it is not published.
 *
 * Compare the output entry with the identity and size verified by the claim.
 * Hard links preserve identity. A platform can supply a freshly verified
 * identity after a rename changes it.
 *
 * Checked before anything is let go: after this the staging copy and the
 * workspace copy both go, and a failed check has to still have a finished PDF
 * to give back. An identity that could not be read is not a match, which is
 * what makes a refused inspection safe.
 */

/*
 * The publication record protects cleanup until it is safe to retire the
 * private copy and its journal.
 */
function verifyOriginalForCleanup(job, paths, outcome) {
    try {
        requireOriginal(job.publication, { staged: paths.staged, expected: outcome.original, cause: null,
            candidate: { path: paths.final, identity: outcome.claimedIdentity, size: outcome.claimedSize } });
    } catch (error) {
        const wording = message("publicationOriginalRetained");
        throw new IssueError(wording, { cause: error, issues: failureIssues(error).map((issue) => ({ ...issue, stage: "cleanup", params: {}, message: wording })) });
    }
}

function settleSaved(job, paths, outcome) {
    verifyOriginalForCleanup(job, paths, outcome);
    job.storage.rememberPublished(paths.final, outcome.original, outcome.original.identity === outcome.claimedIdentity);
    const cleanup = outcome.staging ? job.operations.closeStaging(outcome.staging) : [];
    job.cleanupIssues.push(...cleanup);
    if (cleanup.length === 0 && removeOwned(job, paths.staged)) {
        releaseOwnedArtifact(job, paths.staged);
    }
    if (job.cleanupIssues.some((issue) => issue.code === ISSUE.canceled)) { job.progress.requestStop(); }
}

module.exports = { settleSaved, verifyOriginalForCleanup };
