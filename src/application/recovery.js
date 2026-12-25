"use strict";
const { message, issueMessage, publicationFailureDetails } = require("../core/messages.js");

const { requireOriginal } = require("./publication-name.js");
const { releaseOwnedArtifact } = require("./workspace.js");
const { verifyOriginalForCleanup, matchesPublishedName, verifyPublishedBytes } = require("./settling.js");
const { ISSUE, issuesOf, failureIssues, hasFatalIssue } = require("../core/outcomes.js");
const { IssueError, OperationError, diagnosticText, isUserCanceled } = require("../core/errors.js");
const { matchesArtifact, recoveryDestination } = require("../core/artifacts.js");
const { claimAvailable } = require("./destination.js");
const { validateObservedPdf } = require("./staging.js");
const { INVALID_PDF } = require("../core/pdf-validation.js");
const { RECOVERY_JOURNAL_VERSION, retentionMarker, fileForRetentionMarker } = require("../core/workspaces.js");
const { RECOVERED_PDF_NAME } = require("../core/naming.js");

const privateCopyPending = (path) => ({ kind: "interrupted-private-copy-retained", path });

// Remove the private staging copy and its directory after a settled claim.
function clearAway(operations, outcome) {
    return outcome.staging ? operations.closeStaging(outcome.staging) : [];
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
async function recoveredDownloads({ job, paths, confirmed, facts, area, volumeUUID }, retainJournal) {
    const issues = [];
    let release = false;
    try {
        job.storage.rememberPublished(paths.final, facts, confirmed, volumeUUID);
        if (area) { issues.push(...job.operations.closeStaging(area)); }
        if (issues.length === 0) {
            await verifyOriginalForCleanup(job, paths, { original: facts, publicCopy: confirmed });
            const removed = job.operations.removeFile(paths.staged);
            if (removed.state === "failed") { issues.push(removed.issue); }
            else {
                if (!retainJournal) { releaseOwnedArtifact(job, paths.staged); }
                release = true;
            }
        }
    } catch (error) { issues.push(...issuesOf(error, "cleanup")); }
    return { path: paths.final, issues, release };
}

async function downloadsRecovery(job, paths, retainJournal = false) {
    let context = null;
    try {
        requireOriginal(job.publication, { staged: paths.staged, expected: paths.original, cause: null });
        const facts = paths.original;
        const target = recoveryDestination(await job.storage.downloads(), paths.intended, paths.staged);
        // Only a "recovered" result is read; a retained one carries its path and issues.
        if (target.kind === "workspace") { return { path: target.path, issues: [], unavailable: true }; }
        const destination = target.path;
        context = { job, paths: { staged: paths.staged, final: destination, original: paths.original }, facts, from: paths.staged, claimed: facts, area: null, diagnostic: null, recovery: true };
        await claimAvailable(context, destination, job.operations.checkpoint);
    } catch (error) {
        if (error && Object.hasOwn(error, "recovery")) { throw error; }
        requireOriginal(job.publication, { staged: paths.staged, expected: paths.original, cause: error, candidate: context?.area ? { folder: context.area.directory } : null });
        const cleanup = context?.area ? job.operations.closeStaging(context.area) : [];
        if (isUserCanceled(error)) {
            if (cleanup.length === 0) { throw error; }
            throw new IssueError(message("stopped"), { cause: error, issues: [...issuesOf(error, "recovery"), ...cleanup] });
        }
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
    let observed = null;
    try {
        const observe = () => job.publication.recoveryFacts(staged);
        observed = observe();
        if (observed === null) { return { kind: "absent" }; }
        if (observed.identity && observed.size === 0) { return { kind: "invalid", invalid: observed }; }
        return { verified: await validateObservedPdf(job, staged, pages, { observed, observe }) };
    } catch (error) {
        if (!(error instanceof OperationError) || isUserCanceled(error) || hasFatalIssue(failureIssues(error))) { throw error; }
        if (error.evidence === INVALID_PDF) { return { kind: "invalid", invalid: observed }; }
        return { kind: "deferred", diagnostic: { kind: "interrupted-validation-deferred", path: staged, issues: issuesOf(error, "recovery") } };
    }
}

function discardCandidate(job, staged, diagnostics) {
    const removed = job.operations.removeFile(staged);
    if (removed.state === "failed") {
        return { release: false, diagnostics: [...diagnostics, removed.issue] };
    }
    return { release: true, diagnostics };
}

function discardInvalidCandidate(job, staged, invalid, diagnostics) {
    try {
        const observed = job.publication.recoveryFacts(staged);
        if (observed === null) { return { release: true, diagnostics }; }
        if (observed.identity === invalid.identity && observed.size === invalid.size && observed.version === invalid.version &&
            observed.entryIdentity === invalid.entryIdentity) {
            return discardCandidate(job, staged, diagnostics);
        }
        return { release: false, diagnostics: [...diagnostics, privateCopyPending(staged)] };
    } catch (error) {
        if (!(error instanceof OperationError) || isUserCanceled(error)) { throw error; }
        return { release: false, diagnostics: [...diagnostics, ...issuesOf(error, "recovery"), privateCopyPending(staged)] };
    }
}

function isConfirmedHardLink(observed, { original, publicCopy }) {
    return Boolean(original.entryIdentity) && original.entryIdentity === publicCopy.entryIdentity &&
        observed.entryIdentity === original.entryIdentity;
}

async function cleanupPublishedOriginal(job, staged, published, diagnostics) {
    const expected = published.original;
    try {
        const observed = job.publication.recoveryFacts(staged);
        if (observed === null) { return { release: true, diagnostics }; }
        const unchanged = matchesArtifact(observed, expected) &&
            (!expected.entryIdentity || observed.entryIdentity === expected.entryIdentity);
        const publicObserved = job.publication.recoveryFacts(published.path);
        const publicExpected = published.volumeUUID && publicObserved
            ? await job.publication.rebindPublicCopy(published, publicObserved)
            : published.publicCopy;
        if (publicExpected && matchesPublishedName(publicObserved, publicExpected) && (isConfirmedHardLink(observed, published) ||
            unchanged && await verifyPublishedBytes(job, { staged, final: published.path }, { original: observed, publicCopy: publicObserved }))) {
            const result = discardCandidate(job, staged, diagnostics);
            if (!result.release) { result.diagnostics.push(privateCopyPending(staged)); }
            return result;
        }
        throw new OperationError(message("publicationOriginalRetained"), { diagnostic: { expected, observed, publicPath: published.path, publicObserved } });
    } catch (error) {
        if (!(error instanceof OperationError) || isUserCanceled(error) || hasFatalIssue(failureIssues(error))) { throw error; }
        const issue = issueMessage(ISSUE.cleanup, "cleanup", "publicationOriginalRetained");
        return { release: false, diagnostics: [...diagnostics, {
            ...issue, diagnostic: { ...error.diagnostic, path: staged }
        }, privateCopyPending(staged)] };
    }
}

async function recoverStagingEntries(operations, staging) {
    const issues = [];
    for (const area of staging) { issues.push(...await operations.recoverStaging(area)); }
    return issues;
}

async function settleInterruptedClaims(job, staged, journal, { verified, diagnostics }) {
    const claims = [[journal.recoveryClaim, true], [journal.claim, false]].filter(([claim]) => claim?.strategy === "exclusive-create");
    for (const [claim, recovery] of claims) {
        const observed = await job.publication.settleExclusiveClaim(staged, verified, claim).catch((error) => {
            if (!(error instanceof OperationError)) { throw error; }
            throw new OperationError(message("publicationOriginalRetained"), { cause: error,
                diagnostic: { path: claim.path, message: diagnosticText(error) } });
        });
        if (observed.state === "complete") {
            const path = job.publication.actualPath(claim.path, observed.claimed, observed.directory);
            job.storage.rememberPublished(path, verified, observed.claimed, observed.volumeUUID);
            const published = { path, original: verified, publicCopy: observed.claimed, volumeUUID: observed.volumeUUID };
            const kind = recovery ? "interrupted-recovery" : "interrupted-save";
            return cleanupPublishedOriginal(job, staged, published, [{ kind, path }, ...diagnostics]);
        }
        job.storage.rememberClaim(null, recovery);
        if (observed.state === "unrelated") { diagnostics.push({ kind: "interrupted-entry-left", path: claim.path }); }
    }
    return null;
}

async function recoverVerified(job, staged, journal, { verified, diagnostics, cleanup, workspace }) {
    const settled = await settleInterruptedClaims(job, staged, journal, { verified, diagnostics }).catch((error) => {
        if (!(error instanceof OperationError) || isUserCanceled(error)) { throw error; }
        return { release: false, diagnostics: [...diagnostics, privateCopyPending(staged), ...issuesOf(error, "recovery")] };
    });
    if (settled) { return settled; }
    const adopted = { ...job, cleanupIssues: [] };
    const recovery = await downloadsRecovery(adopted, { staged, intended: journal.intended, original: verified }, true);
    if (cleanup.length === 0 && job.storage.hasPendingStaging(retentionMarker(journal.file))) {
        diagnostics.push({ kind: "interrupted-staging-retained", path: workspace });
    }
    diagnostics.push(...recovery.issues, ...adopted.cleanupIssues);
    if (recovery.path === staged) {
        diagnostics.push(recovery.unavailable
            ? { kind: "interrupted-downloads-unavailable", path: staged } : privateCopyPending(staged));
        return { release: false, diagnostics };
    }
    const possibleCopy = [journal.claim, journal.recoveryClaim].find((claim) => claim && claim.strategy !== "exclusive-create")?.path;
    const diagnostic = { kind: "interrupted-recovery", path: recovery.path,
        ...(possibleCopy ? { possibleCopy } : {}) };
    return { release: recovery.release, diagnostics: [diagnostic, ...diagnostics, ...(recovery.release ? [] : [privateCopyPending(staged)])] };
}

async function recoverRecorded(job, workspace, journal) {
    const cleanup = await recoverStagingEntries(job.operations, journal.staging);
    const diagnostics = cleanup.length > 0 ? [{ kind: "interrupted-staging-retained", path: workspace, issues: cleanup }] : [];
    const staged = `${workspace}/${journal.file}`;
    if (journal.published) { return cleanupPublishedOriginal(job, staged, journal.published, diagnostics); }
    if (journal.discarded) { return discardInvalidCandidate(job, staged, journal.discarded, diagnostics); }
    const { kind, diagnostic: deferred, verified, invalid } = await inspectInterrupted(job, staged, journal.pages);
    if (kind === "absent") { return { release: true, diagnostics }; }
    if (kind === "deferred") { return { release: false, diagnostics: [...diagnostics, deferred] }; }
    if (kind === "invalid") {
        job.storage.rememberDiscarded(invalid);
        return discardInvalidCandidate(job, staged, invalid, diagnostics);
    }
    if (journal.validationPending) {
        return { release: false, diagnostics: [...diagnostics, { kind: "interrupted-validation-pending", path: staged }] };
    }
    return recoverVerified(job, staged, journal, { verified, diagnostics, cleanup, workspace });
}

async function recoverUnreadable(job, workspace, marker) {
    const file = fileForRetentionMarker(marker);
    const staged = `${workspace}/${file}`;
    const record = { version: RECOVERY_JOURNAL_VERSION, file, intended: `${workspace}/${RECOVERED_PDF_NAME}`,
        pages: null, claim: null, staging: [] };
    job.storage.replaceJournal(marker, record);
    const result = await recoverRecorded(job, workspace, record);
    const recovered = result.diagnostics.find(({ kind }) => kind === "interrupted-recovery");
    let kind = "unreadable-journal-deferred";
    if (result.release) { kind = "unreadable-journal-cleared"; }
    if (recovered) { kind = "unreadable-journal-recovered"; }
    const diagnostics = result.diagnostics.filter(({ kind: entry }) =>
        !["interrupted-recovery", "interrupted-downloads-unavailable", "interrupted-private-copy-retained"].includes(entry));
    return { ...result, diagnostics: [{ kind, path: recovered?.path ?? staged }, ...diagnostics] };
}

function recoverInterrupted(job, workspace, journal, marker) {
    if (journal === null) { return recoverUnreadable(job, workspace, marker); }
    return recoverRecorded(job, workspace, journal);
}

module.exports = { keep, recoverInterrupted };
