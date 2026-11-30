"use strict";
const { requireOriginal, confirmClaim } = require("./publication-name.js");
const { requireValidatedArtifact, isPublished } = require("../core/artifacts.js");
const { keep } = require("./recovery.js");
const { settleSaved } = require("./settling.js");
const { issueMessage } = require("../core/messages.js");
const { ISSUE, issuesOf, failureIssues } = require("../core/outcomes.js");
const { IssueError, diagnosticText, isUserCanceled } = require("../core/errors.js");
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

async function failedPublication(context, error, issueStart) {
    const { job, paths, claimed, area } = context;
    if (error && Object.hasOwn(error, "recovery")) { throw error; }
    if (isUserCanceled(error) && isPublished(job.publication.facts(paths.final), {
        claimedIdentity: claimed.identity, claimedSize: claimed.size
    })) {
        confirmClaim(context);
        try { job.progress.requestStop(); }
        catch (fault) { job.cleanupIssues.push(...issuesOf(fault, "cleanup")); }
        return saved(context, issueStart);
    }
    requireOriginal(job.publication, { staged: paths.staged, expected: context.facts, cause: error, candidate: area ? { folder: area.directory } : null });
    const failure = await keep(job, paths, { reasons: [diagnosticText(error)], staging: area });
    const issues = [{ ...issueMessage(publicationCode(error), "publication", "publicationDestinationFailed"),
        diagnostic: publicationDiagnostic(context, error) }, ...failure.issues.slice(1)];
    throw new IssueError(failure.message, { cause: failure, recovery: failure.recovery, issues });
}

function originalFacts(publication, staged) {
    try { return publication.facts(staged); }
    catch (error) { return requireOriginal(publication, { staged, expected: null, cause: error }); }
}

/** Exact native claims retry positively classified collisions using the same validated PDF. */
async function publishPdf(job, staged, destination) {
    requireValidatedArtifact(job.artifacts, staged);
    const facts = originalFacts(job.publication, staged);
    const paths = { staged, final: destination, intended: destination, original: facts };
    if (!facts.identity || facts.size <= 0) {
        return requireOriginal(job.publication, { staged, expected: facts, cause: null });
    }
    const context = { job, paths, facts, area: null, from: staged, claimed: facts, diagnostic: null };
    const issueStart = job.cleanupIssues.length;
    try { await claimAvailable(context, destination, () => job.progress.phase("progressSavingPdf")); }
    catch (error) { return failedPublication(context, error, issueStart); }
    return saved(context, issueStart);
}
module.exports = { publishPdf };
