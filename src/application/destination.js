"use strict";
const { message, issueMessage } = require("../core/messages.js");
const { requireOriginal, unconfirmedClaim, confirmClaim } = require("./publication-name.js");
const { issuesOf, ISSUE } = require("../core/outcomes.js");
const { OperationError } = require("../core/errors.js");
const { dirname } = require("../core/paths.js");
const { collisionPath, MAXIMUM_SUFFIX } = require("../core/naming.js");
const needsStaging = (state) => ["cross-device", "unsupported"].includes(state);

// A failed copy carries its error; a finished one carries the copy's facts.
function copyBeside(job, staged, area, expected) {
    try { job.operations.openStaging(area); }
    catch (error) { return { area: null, error }; }
    try {
        job.operations.copyBeside(staged, area.file);
        const written = job.publication.facts(area.file);
        // An unmeasured or empty original matches nothing, whatever the copy reports.
        if (expected <= 0 || written.size !== expected || !written.identity) {
            throw new OperationError(message("stagedFileSizeMismatch", { found: written.size, expected }));
        }
        return { area, identity: written.identity, size: written.size };
    } catch (error) { return { area, error }; }
}

function destinationCopy(context) {
    const { job, paths, facts } = context;
    requireOriginal(job.publication, { staged: paths.staged, expected: context.facts, cause: null });
    const area = job.operations.stagingArea(paths.final);
    const copied = copyBeside(job, paths.staged, area, facts.size);
    context.area = copied.area;
    requireOriginal(job.publication, { staged: paths.staged, expected: context.facts, cause: copied.error,
        candidate: copied.area ? { folder: copied.area.directory, identity: copied.identity, size: copied.size } : null });
    if (copied.error) { throw copied.error; }
    Object.assign(context, { from: area.file, claimed: { identity: copied.identity, size: facts.size } });
}

function requireExactParent({ exactParent, paths, job }) {
    if (!exactParent) { return; }
    const path = dirname(paths.final);
    if (job.destinationNames.directoryIdentity(path) !== exactParent) {
        throw new OperationError(message("destinationChanged", { path }));
    }
}

function link(context) {
    requireExactParent(context);
    return context.job.publication.link(context.from, context.paths.final);
}

async function claim(context) {
    const { job, paths } = context;
    context.diagnostic = null;
    let outcome = link(context);
    if (needsStaging(outcome.state)) {
        if (!context.area) { requireExactParent(context); destinationCopy(context); outcome = link(context); }
        if (needsStaging(outcome.state) && job.publication.rename) {
            requireExactParent(context);
            outcome = await job.publication.rename(context.from, paths.final);
        }
    }
    Object.assign(context, { diagnostic: { ...outcome.diagnostic, state: outcome.state } });
    return outcome;
}

/** Atomic claims share collision policy; callers own confirmation, release and checkpoints. */
async function claimAvailable(context, destination, checkpoint) {
    for (let attempt = 1; attempt < MAXIMUM_SUFFIX; attempt += 1) {
        context.paths.final = collisionPath(destination, attempt);
        context.attempted = false;
        checkpoint();
        context.attempted = true;
        const outcome = await claim(context);
        if (outcome.state === "created") {
            if (outcome.claimed) { Object.assign(context, { claimed: outcome.claimed }); }
            try { confirmClaim(context); }
            finally {
                try { outcome.close?.(); }
                catch (error) { context.job.cleanupIssues.push(...issuesOf(error, "cleanup")); }
            }
            return;
        }
        if (outcome.state === "unknown") {
            throw unconfirmedClaim(context.job.publication, { staged: context.paths.staged, original: context.facts,
                path: context.paths.final, claimed: context.claimed, diagnostic: outcome.diagnostic });
        }
        if (outcome.state !== "exists") { throw new OperationError(message("publicationClaimFailed", { state: outcome.state })); }
        if (context.exactParent) {
            const issue = issueMessage(ISSUE.outputExists, "publication", "outputExists", { path: destination });
            throw new OperationError(issue.message, { issues: [issue] });
        }
    }
    throw new OperationError(message("uniqueOutputUnavailable"));
}

module.exports = { claimAvailable };
