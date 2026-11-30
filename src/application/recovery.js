"use strict";
const { message, publicationFailureDetails } = require("../core/messages.js");

const { requireOriginal } = require("./publication-name.js");
const { releaseOwnedArtifact } = require("./workspace.js");
const { ISSUE, issuesOf, failureIssues } = require("../core/outcomes.js");
const { IssueError, diagnosticText } = require("../core/errors.js");
const { basename } = require("../core/paths.js");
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
function releaseRecoveredArtifact(job, staged, recovered, cleanup) {
    if (recovered !== staged) {
        try { releaseOwnedArtifact(job, staged); }
        catch (error) { cleanup.push(...issuesOf(error, "cleanup")); }
    }
}

function recoveredDownloads({ job, paths, claimed, facts, area }) {
    const issues = [];
    requireOriginal(job.publication, { staged: paths.staged, expected: facts, cause: null,
        candidate: { path: paths.final, identity: claimed.identity, size: claimed.size } });
    try {
        if (area) { issues.push(...job.operations.closeStaging(area)); }
        const removed = job.operations.removeFile(paths.staged);
        if (removed.state === "failed") { issues.push(removed.issue); }
    } catch (error) { issues.push(...issuesOf(error, "cleanup")); }
    return { state: "recovered", path: paths.final, issues };
}

async function downloadsRecovery(job, paths) {
    let context = null;
    try {
        requireOriginal(job.publication, { staged: paths.staged, expected: paths.original, cause: null });
        const facts = paths.original;
        const target = recoveryDestination(job.storage.downloads, paths.intended, paths.staged);
        // Only a "recovered" result is read; a retained one carries its path and issues.
        if (target.kind === "workspace") { return { path: target.path, issues: [] }; }
        const destination = target.path;
        context = { job, paths: { staged: paths.staged, final: destination, original: paths.original }, facts, from: paths.staged, claimed: facts, area: null, diagnostic: null };
        await claimAvailable(context, destination, () => undefined);
        return recoveredDownloads(context);
    } catch (error) {
        if (error && Object.hasOwn(error, "recovery")) { throw error; }
        requireOriginal(job.publication, { staged: paths.staged, expected: paths.original, cause: error, candidate: context?.area ? { folder: context.area.directory } : null });
        const cleanup = context?.area ? job.operations.closeStaging(context.area) : [];
        const [issue] = failureIssues(error);
        return { path: paths.staged, issues: [{ code: issue.code === ISSUE.operation ? ISSUE.recovery : issue.code, stage: "recovery", params: {},
            message: message("downloadsRecoveryFailed"), diagnostic: { message: diagnosticText(error), path: context?.paths.final, detail: context?.diagnostic } }, ...cleanup] };
    }
}

async function keep(job, paths, outcome) {
    if (typeof paths.intended !== "string") { throw new Error(message("publicationIntentMissing")); }
    requireOriginal(job.publication, { staged: paths.staged, expected: paths.original, cause: null });
    const cleanup = clearAway(job.operations, outcome);

    const downloads = await downloadsRecovery(job, paths);
    const rescue = downloads.state === "recovered" ? downloads : job.operations.setAside( paths.staged, job.publication, { intendedName: basename(paths.intended), original: paths.original });
    const recovered = rescue.path;
    if (recovered === paths.staged) { requireOriginal(job.publication, { staged: paths.staged, expected: paths.original, cause: null }); }

    releaseRecoveredArtifact(job, paths.staged, recovered, cleanup);

    const failure = new IssueError(publicationFailureDetails(outcome.reasons, recovered), { recovery: recovered, issues: [{ code: ISSUE.publication, stage: "publication", params: {}, message: message("publicationDestinationFailed"), diagnostic: outcome.reasons }, ...cleanup, ...rescue.issues, ...(downloads.state === "recovered" ? [] : downloads.issues)] });
    return failure;
}

module.exports = { keep };
