"use strict";
const { message, publicationFailureDetails } = require("../core/messages.js");

const { requireOriginal } = require("./publication-name.js");
const { releaseOwnedArtifact } = require("./workspace.js");
const { verifyOriginalForCleanup } = require("./settling.js");
const { ISSUE, issuesOf, failureIssues } = require("../core/outcomes.js");
const { IssueError, diagnosticText } = require("../core/errors.js");
const { recoveryDestination } = require("../core/artifacts.js");
const { claimAvailable } = require("./destination.js");

// Remove the private staging copy and its directory after a settled claim.
function clearAway(operations, outcome) {
    return outcome.staging ? operations.closeStaging( outcome.staging) : [];
}

/*
 * Every way publication can fail ends here. The finished PDF is in the
 * workspace, where it was built and where it has stayed, so it is put
 * somewhere that will outlive the run and the message says where.
 *
 * Setting aside is best effort: when it fails the file stays where it was,
 * and the workspace has to stay with it. The artifact lifecycle retains it
 * until the PDF is confirmed somewhere else.
 */
function recoveredDownloads({ job, paths, claimed, facts, area }) {
    const issues = [];
    try {
        verifyOriginalForCleanup(job, paths, { original: facts, claimedIdentity: claimed.identity, claimedSize: claimed.size });
        if (area) { issues.push(...job.operations.closeStaging(area)); }
        const removed = job.operations.removeFile(paths.staged);
        if (removed.state === "failed") { issues.push(removed.issue); }
        else { releaseOwnedArtifact(job, paths.staged); }
    } catch (error) { issues.push(...issuesOf(error, "cleanup")); }
    return { path: paths.final, issues };
}

async function downloadsRecovery(job, paths) {
    let context = null;
    try {
        requireOriginal(job.publication, { staged: paths.staged, expected: paths.original, cause: null });
        const facts = paths.original;
        const target = recoveryDestination(await job.storage.downloads(), paths.intended, paths.staged);
        // Only a "recovered" result is read; a retained one carries its path and issues.
        if (target.kind === "workspace") { return { path: target.path, issues: [] }; }
        const destination = target.path;
        context = { job, paths: { staged: paths.staged, final: destination, original: paths.original }, facts, from: paths.staged, claimed: facts, area: null, diagnostic: null };
        await claimAvailable(context, destination, job.operations.checkpoint);
    } catch (error) {
        if (error && Object.hasOwn(error, "recovery")) { throw error; }
        requireOriginal(job.publication, { staged: paths.staged, expected: paths.original, cause: error, candidate: context?.area ? { folder: context.area.directory } : null });
        const cleanup = context?.area ? job.operations.closeStaging(context.area) : [];
        const [issue, ...additional] = failureIssues(error);
        return { path: paths.staged, issues: [{ code: [ISSUE.operation, ISSUE.publication].includes(issue.code) ? ISSUE.recovery : issue.code, stage: "recovery", params: {},
            message: message("downloadsRecoveryFailed"), diagnostic: { message: diagnosticText(error), path: context?.paths.final, detail: context?.diagnostic } }, ...additional, ...cleanup] };
    }
    return recoveredDownloads(context);
}

async function keep(job, paths, outcome) {
    if (typeof paths.intended !== "string") { throw new Error(message("publicationIntentMissing")); }
    requireOriginal(job.publication, { staged: paths.staged, expected: paths.original, cause: null });
    const cleanup = clearAway(job.operations, outcome);

    const downloads = await downloadsRecovery(job, paths);
    const recovered = downloads.path;
    if (recovered === paths.staged) {
        requireOriginal(job.publication, { staged: paths.staged, expected: paths.original, cause: null });
    }

    return new IssueError(publicationFailureDetails(outcome.reasons, recovered), { recovery: recovered, issues: [
        { code: ISSUE.publication, stage: "publication", params: {}, message: message("publicationDestinationFailed"), diagnostic: outcome.reasons },
        ...cleanup, ...downloads.issues
    ] });
}

module.exports = { keep };
