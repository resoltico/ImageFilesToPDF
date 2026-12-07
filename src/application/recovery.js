"use strict";
const { message, publicationFailureDetails } = require("../core/messages.js");

const { requireOriginal } = require("./publication-name.js");
const { releaseOwnedArtifact } = require("./workspace.js");
const { verifyOriginalForCleanup } = require("./settling.js");
const { ISSUE, issuesOf, failureIssues, hasFatalIssue } = require("../core/outcomes.js");
const { IssueError, OperationError, diagnosticText, isUserCanceled } = require("../core/errors.js");
const { recoveryDestination } = require("../core/artifacts.js");
const { claimAvailable } = require("./destination.js");
const { validateObservedPdf } = require("./staging.js");
const { INVALID_PDF } = require("../core/pdf-validation.js");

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
function recoveredDownloads({ job, paths, claimed, facts, area }, retainJournal) {
    const issues = [];
    try {
        verifyOriginalForCleanup(job, paths, { original: facts, claimedIdentity: claimed.identity, claimedSize: claimed.size });
        job.storage.rememberPublished(paths.final);
        if (area) { issues.push(...job.operations.closeStaging(area)); }
        if (issues.length > 0) { return { path: paths.final, issues }; }
        const removed = job.operations.removeFile(paths.staged);
        if (removed.state === "failed") { issues.push(removed.issue); }
        else if (!retainJournal) { releaseOwnedArtifact(job, paths.staged); }
    } catch (error) { issues.push(...issuesOf(error, "cleanup")); }
    return { path: paths.final, issues };
}

async function downloadsRecovery(job, paths, retainJournal = false) {
    let context = null;
    try {
        requireOriginal(job.publication, { staged: paths.staged, expected: paths.original, cause: null });
        const facts = paths.original;
        const target = recoveryDestination(await job.storage.downloads(), paths.intended, paths.staged);
        // Only a "recovered" result is read; a retained one carries its path and issues.
        if (target.kind === "workspace") { return { path: target.path, issues: [] }; }
        const destination = target.path;
        context = { job, paths: { staged: paths.staged, final: destination, original: paths.original }, facts, from: paths.staged, claimed: facts, area: null, diagnostic: null, recovery: true };
        await claimAvailable(context, destination, job.operations.checkpoint);
    } catch (error) {
        if (error && Object.hasOwn(error, "recovery")) { throw error; }
        requireOriginal(job.publication, { staged: paths.staged, expected: paths.original, cause: error, candidate: context?.area ? { folder: context.area.directory } : null });
        const cleanup = context?.area ? job.operations.closeStaging(context.area) : [];
        const [issue, ...additional] = failureIssues(error);
        return { path: paths.staged, issues: [{ code: [ISSUE.operation, ISSUE.publication].includes(issue.code) ? ISSUE.recovery : issue.code, stage: "recovery", params: {},
            message: message("downloadsRecoveryFailed"), diagnostic: { message: diagnosticText(error), path: context?.paths.final, detail: context?.diagnostic } }, ...additional, ...cleanup] };
    }
    return recoveredDownloads(context, retainJournal);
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

async function inspectInterrupted(job, staged, pages) {
    try {
        const observe = () => job.publication.recoveryFacts(staged);
        const observed = observe();
        if (observed === null) { return { kind: "absent" }; }
        if (observed.identity && observed.size === 0) { return { kind: "invalid" }; }
        return { verified: await validateObservedPdf(job, staged, pages, { observed, observe }) };
    } catch (error) {
        if (!(error instanceof OperationError) || isUserCanceled(error) || hasFatalIssue(failureIssues(error))) { throw error; }
        if (error.evidence === INVALID_PDF) { return { kind: "invalid" }; }
        return { kind: "deferred", diagnostic: { kind: "interrupted-validation-deferred", issues: issuesOf(error, "recovery") } };
    }
}

function discardCandidate(job, staged, diagnostics, retainJournal) {
    const removed = job.operations.removeFile(staged);
    if (removed.state === "failed") {
        return { release: false, diagnostics: [...diagnostics, removed.issue] };
    }
    return { release: !retainJournal, diagnostics };
}

async function recoverStagingEntries(operations, staging) {
    const issues = [];
    for (const area of staging) { issues.push(...await operations.recoverStaging(area)); }
    return issues;
}

async function recoverInterrupted(job, workspace, journal) {
    const cleanup = await recoverStagingEntries(job.operations, journal.staging);
    const retainJournal = cleanup.length > 0;
    const diagnostics = retainJournal ? [{ kind: "interrupted-staging-retained", issues: cleanup }] : [];
    if (journal.published) { return { release: !retainJournal, diagnostics }; }
    const staged = `${workspace}/${journal.file}`;
    if (journal.discarded) { return discardCandidate(job, staged, diagnostics, retainJournal); }
    const { kind, diagnostic: deferred, verified } = await inspectInterrupted(job, staged, journal.pages);
    if (kind === "absent") { return { release: !retainJournal, diagnostics }; }
    if (kind === "deferred") { return { release: false, diagnostics: [...diagnostics, deferred] }; }
    if (kind === "invalid") {
        job.storage.rememberDiscarded();
        return discardCandidate(job, staged, diagnostics, retainJournal);
    }
    const artifacts = new Map([[staged, { path: staged, state: "validated", verified }]]);
    const adopted = { ...job, workspace, artifacts, cleanupIssues: [] };
    const recovery = await downloadsRecovery(adopted, { staged, intended: journal.intended, original: verified }, retainJournal);
    diagnostics.push(...recovery.issues, ...adopted.cleanupIssues);
    if (recovery.path === staged) { return { release: false, diagnostics }; }
    const possibleCopy = journal.claim ?? journal.recoveryClaim;
    const diagnostic = { kind: "interrupted-recovery", path: recovery.path,
        ...(possibleCopy ? { possibleCopy } : {}) };
    return { release: !retainJournal, diagnostics: [diagnostic, ...diagnostics] };
}

module.exports = { keep, recoverInterrupted };
