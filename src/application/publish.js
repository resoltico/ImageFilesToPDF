"use strict";
const { requireOriginal, confirmClaim, observeClaim } = require("./publication-name.js");
const { requireValidatedArtifact, isPublished } = require("../core/artifacts.js");
const { keep } = require("./recovery.js");
const { settleSaved } = require("./settling.js");
const { issueMessage } = require("../core/messages.js");
const { ISSUE, issuesOf, failureIssues } = require("../core/outcomes.js");
const { IssueError, diagnosticText, isUserCanceled } = require("../core/errors.js");
const { releaseOwnedArtifact } = require("./workspace.js");
const { claimAvailable } = require("./destination.js");

function saved({ job, paths, claimed, facts, area }, issueStart) {
    try {
        settleSaved(job, paths, { original: facts, claimedIdentity: claimed.identity, claimedSize: claimed.size, staging: area });
    } catch (error) { job.cleanupIssues.push(...issuesOf(error, "cleanup")); }
    try { return { state: "saved", path: paths.final, issues: job.cleanupIssues.slice(issueStart) }; }
    catch (error) {
        return { state: "saved", path: paths.final, issues: issuesOf(error, "cleanup") };
    }
}

function publicationCode(error) {
    const [issue] = failureIssues(error);
    return issue.code === ISSUE.operation ? ISSUE.publication : issue.code;
}

function publicationDiagnostic(context, error) {
    const diagnostic = context.diagnostic ?? failureIssues(error)[0].diagnostic;
    const detail = typeof diagnostic?.message === "string" && diagnostic.message.trim() ? diagnostic.message : diagnosticText(error);
    return { ...diagnostic, message: detail };
}

function savedAtStop(context, issueStart) {
    const { job, claimed } = context;
    const observed = observeClaim(context);
    if (!context.attempted || !isPublished(observed, { claimedIdentity: claimed.identity, claimedSize: claimed.size })) { return null; }
    confirmClaim(context, observed);
    try { job.progress.requestStop(); }
    catch (fault) { job.cleanupIssues.push(...issuesOf(fault, "cleanup")); }
    return saved(context, issueStart);
}

function settleExactFailure({ job, paths, facts, area }, error) {
    const issues = [...issuesOf(error, "publication"), ...(area ? job.operations.closeStaging(area) : [])];
    if (issues.length === 1 && issues[0].code === ISSUE.outputExists) {
        const removed = job.operations.removeFile(paths.staged);
        if (removed.state === "removed") {
            try { releaseOwnedArtifact(job, paths.staged); }
            catch (failure) { issues.push(...issuesOf(failure, "cleanup")); }
            return { state: "failed", issues };
        }
        issues.push(removed.issue);
    }
    requireOriginal(job.publication, { staged: paths.staged, expected: facts, cause: error });
    const [issue] = issues;
    throw new IssueError(issue.message, { cause: error, recovery: paths.staged, issues });
}

async function recoverAfterFailure(context, error) {
    const { job, paths, area } = context;
    requireOriginal(job.publication, { staged: paths.staged, expected: context.facts, cause: error, candidate: area ? { folder: area.directory } : null });
    if (context.exactParent) { return settleExactFailure(context, error); }
    const failure = await keep(job, paths, { reasons: [diagnosticText(error)], staging: area });
    const issues = [{ ...issueMessage(publicationCode(error), "publication", "publicationDestinationFailed"),
        diagnostic: publicationDiagnostic(context, error) }, ...failure.issues.slice(1)];
    throw new IssueError(failure.message, { cause: failure, recovery: failure.recovery, issues });
}

async function failedPublication(context, error, issueStart) {
    if (error && Object.hasOwn(error, "recovery")) { throw error; }
    if (!isUserCanceled(error)) { return recoverAfterFailure(context, error); }
    try {
        return savedAtStop(context, issueStart) ?? await recoverAfterFailure(context, error);
    } catch (failure) {
        const issues = issuesOf(failure, "publication");
        if (issues.some((issue) => issue.code === ISSUE.canceled)) { throw failure; }
        const [issue] = issues;
        throw new IssueError(issue.message, { cause: error,
            ...(failure && Object.hasOwn(failure, "recovery") ? { recovery: failure.recovery } : {}),
            issues: [...issues, ...issuesOf(error, "publication")] });
    }
}

function originalFacts(publication, staged) {
    try { return publication.facts(staged); }
    catch (error) { return requireOriginal(publication, { staged, expected: null, cause: error }); }
}

/** Publish one validated PDF through the native exclusive claim. */
async function publishPdf(job, staged, destination, exactParent = null) {
    requireValidatedArtifact(job.artifacts, staged);
    const facts = originalFacts(job.publication, staged);
    const paths = { staged, final: destination, intended: destination, original: facts };
    if (!facts.identity || facts.size <= 0) {
        return requireOriginal(job.publication, { staged, expected: facts, cause: null });
    }
    const context = { job, paths, facts, area: null, from: staged, claimed: facts, diagnostic: null, exactParent };
    const issueStart = job.cleanupIssues.length;
    try { await claimAvailable(context, destination, () => job.progress.phase("progressSavingPdf")); }
    catch (error) { return failedPublication(context, error, issueStart); }
    return saved(context, issueStart);
}
module.exports = { publishPdf };
