"use strict";
const { message } = require("../core/messages.js");
const { IssueError, errorMessage } = require("../core/errors.js");
const { ISSUE, failureIssues } = require("../core/outcomes.js");
const { isPublished, matchesArtifact } = require("../core/artifacts.js");
const { dirname } = require("../core/paths.js");

function originalObservation(publication, staged) {
    try { return { observed: publication.facts(staged) }; }
    catch (failure) { return { observed: { error: errorMessage(failure) }, failure }; }
}

function requireOriginal(publication, { staged, expected, cause, candidate = null }) {
    const { observed, failure } = originalObservation(publication, staged);
    // An original that could not be measured (expected null) is never confirmed.
    if (matchesArtifact(observed, expected)) { return; }
    const wording = message("publicationOriginalUnknown");
    const previous = failureIssues(cause);
    throw new IssueError(wording, { cause: cause ?? failure, recovery: null, issues: [{ code: "fault", stage: "publication", params: {}, message: wording,
        diagnostic: { path: staged, expected, observed, ...(candidate ? { candidate } : {}) } },
    ...(previous.some((issue) => issue.code === ISSUE.cleanup) ? previous : [])] });
}

function unconfirmedClaim(publication, { staged, original, path, claimed, diagnostic = null }) {
    const wording = message("publicationClaimUnverified");
    try { requireOriginal(publication, { staged, expected: original, cause: null, candidate: { path, ...claimed } }); }
    catch (error) {
        if (diagnostic !== null) { error.issues[0].diagnostic.detail = diagnostic; }
        return error;
    }
    return new IssueError(wording, { recovery: staged, issues: [{ code: ISSUE.publicationUncertain, stage: "publication", params: {}, message: wording,
        diagnostic: { path, claimed, detail: diagnostic } }] });
}

/** Keep the verified private original if a public claim's stored name cannot be confirmed. */
function actualPublicationPath(publication, { staged, original, path, claimed }) {
    try { return publication.actualPath(path, claimed); }
    catch (error) {
        let originalFailure = null;
        try { requireOriginal(publication, { staged, expected: original, cause: error }); }
        catch (failure) { originalFailure = failure; }
        const underlying = failureIssues(error);
        const primary = underlying.findIndex((issue) => issue.code !== ISSUE.cleanup);
        const code = originalFailure ? ISSUE.fault : underlying[primary]?.code ?? ISSUE.publicationUncertain;
        const stack = underlying[primary]?.diagnostic?.stack;
        const wording = message(originalFailure ? "publicationNameAndOriginalUnverified" : "publicationNameUnverifiedAndOriginalKept");
        throw new IssueError(wording, { cause: originalFailure ?? error, recovery: originalFailure ? null : staged, stack: error?.stack,
            issues: [{ code: [ISSUE.operation, ISSUE.publication].includes(code) ? ISSUE.publicationUncertain : code, stage: "publication", params: {}, message: wording,
                diagnostic: { ...(stack ? { stack } : {}), message: `${wording} ${errorMessage(error)}`, folder: dirname(path), claimedIdentity: claimed.identity, claimedSize: claimed.size,
                    ...(originalFailure ? originalFailure.issues[0].diagnostic : {}) } }, ...underlying.filter((unused, index) => index !== primary)] });
    }
}
function claimTarget({ paths, facts, claimed }) {
    return { staged: paths.staged, original: facts, path: paths.final, claimed };
}

function observeClaim(context) {
    const { publication } = context.job;
    const target = claimTarget(context);
    try { return publication.facts(target.path); }
    catch (error) {
        throw unconfirmedClaim(publication, { ...target,
            diagnostic: { message: errorMessage(error), code: error?.code } });
    }
}

function confirmClaim(context, observed = observeClaim(context)) {
    const { job, paths, claimed } = context;
    const target = claimTarget(context);
    if (!isPublished(observed, { claimedIdentity: claimed.identity, claimedSize: claimed.size })) {
        throw unconfirmedClaim(job.publication, target);
    }
    paths.final = actualPublicationPath(job.publication, target);
    const volumeUUID = context.area?.volume ? job.operations.confirmedStagingVolume(context.area, paths.final, observed) : null;
    Object.assign(context, { confirmed: observed, volumeUUID });
}

module.exports = { confirmClaim, observeClaim, requireOriginal, unconfirmedClaim };
