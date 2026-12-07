"use strict";
const { requireOriginal, confirmClaim, observeClaim } = require("./publication-name.js");
const { requireValidatedArtifact, isPublished } = require("../core/artifacts.js");
const { keep } = require("./recovery.js");
const { settleSaved } = require("./settling.js");
const { issueMessage } = require("../core/messages.js");
const { ISSUE, issuesOf, failureIssues } = require("../core/outcomes.js");
const { IssueError, UserCanceled, diagnosticText, isUserCanceled } = require("../core/errors.js");
const { claimAvailable } = require("./destination.js");
const { removeOwned } = require("./owned-cleanup.js");
const { releaseOwnedArtifact } = require("./workspace.js");

async function saved({ job, paths, confirmed, facts, area, strategy, volumeUUID }, issueStart) {
    try {
        await settleSaved(job, paths, { original: facts, publicCopy: confirmed, staging: area, volumeUUID });
    } catch (error) { job.cleanupIssues.push(...issuesOf(error, "cleanup")); }
    try { return { state: "saved", path: paths.final, issues: job.cleanupIssues.slice(issueStart),
        ...(strategy ? { diagnostics: [{ kind: "publication-strategy", strategy }] } : {}) }; }
    catch (error) {
        return { state: "saved", path: paths.final, issues: issuesOf(error, "cleanup") };
    }
}

function publicationDiagnostic(error) {
    const [{ diagnostic }] = failureIssues(error);
    const detail = typeof diagnostic?.message === "string" && diagnostic.message.trim() ? diagnostic.message : diagnosticText(error);
    return { ...diagnostic, message: detail };
}

function savedAtStop(context, issueStart) {
    const { job, claimed } = context;
    if (!context.attempted) { return null; }
    const observed = observeClaim(context);
    if (!isPublished(observed, { claimedIdentity: claimed.identity, claimedSize: claimed.size })) { return null; }
    confirmClaim(context, observed);
    try { job.progress.requestStop(); }
    catch (fault) { job.cleanupIssues.push(...issuesOf(fault, "cleanup")); }
    return saved(context, issueStart);
}

function stoppedPublication(context, error, issueStart) {
    try {
        const confirmed = savedAtStop(context, issueStart);
        if (confirmed) { return confirmed; }
        const { job, paths, facts, area } = context;
        requireOriginal(job.publication, { staged: paths.staged, expected: facts, cause: error });
        job.storage.rememberDiscarded();
        const cleanupStart = job.cleanupIssues.length;
        if (area) { job.cleanupIssues.push(...job.operations.closeStaging(area)); }
        if (removeOwned(job, paths.staged)) { releaseOwnedArtifact(job, paths.staged); }
        throw new UserCanceled({ cause: error,
            issues: [...issuesOf(error, "publication"), ...job.cleanupIssues.slice(cleanupStart)] });
    } catch (failure) {
        const issues = issuesOf(failure, "publication");
        if (issues.some((issue) => issue.code === ISSUE.canceled)) { throw failure; }
        const [issue] = issues;
        throw new IssueError(issue.message, { cause: error,
            ...(failure && Object.hasOwn(failure, "recovery") ? { recovery: failure.recovery } : {}),
            issues: [...issues, ...issuesOf(error, "publication")] });
    }
}

async function recoverAfterFailure(context, error, issueStart) {
    const { job, paths, area } = context;
    requireOriginal(job.publication, { staged: paths.staged, expected: context.facts, cause: error, candidate: area ? { folder: area.directory } : null });
    const [refusal, ...additional] = failureIssues(error);
    const failure = await keep(job, paths, { reasons: [diagnosticText(error)], staging: area }).catch((interrupted) => {
        if (!isUserCanceled(interrupted) || Object.hasOwn(interrupted, "recovery")) { throw interrupted; }
        return stoppedPublication({ ...context, attempted: false, area: null }, interrupted, issueStart);
    });
    const issue = refusal.code === ISSUE.outputExists ? refusal : {
        ...(refusal.code === ISSUE.publication ? refusal :
            issueMessage(refusal.code === ISSUE.operation ? ISSUE.publication : refusal.code, "publication", "publicationDestinationFailed")),
        diagnostic: publicationDiagnostic(error)
    };
    const issues = [issue, ...additional, ...failure.issues.slice(1)];
    throw new IssueError(failure.message, { cause: failure, recovery: failure.recovery, issues });
}

/** Publish the candidate whose identity and bytes passed validation. */
async function publishPdf(job, staged, destination, { parent: exactParent = null, exactFile = false } = {}) {
    const { verified: facts } = requireValidatedArtifact(job.artifacts, staged);
    requireOriginal(job.publication, { staged, expected: facts, cause: null });
    const paths = { staged, final: destination, intended: destination, original: facts };
    const context = { job, paths, facts, area: null, from: staged, claimed: facts, diagnostic: null, exactParent, exactFile };
    const issueStart = job.cleanupIssues.length;
    try { await claimAvailable(context, destination, () => job.progress.phase("progressSavingPdf"), job.operations.checkpoint); }
    catch (error) {
        if (error && Object.hasOwn(error, "recovery")) { throw error; }
        return isUserCanceled(error) ? stoppedPublication(context, error, issueStart) : recoverAfterFailure(context, error, issueStart);
    }
    return saved(context, issueStart);
}
module.exports = { publishPdf };
