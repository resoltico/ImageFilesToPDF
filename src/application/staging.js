"use strict";
const { message } = require("../core/messages.js");
const { matchesArtifact } = require("../core/artifacts.js");
const { IssueError, OperationError } = require("../core/errors.js");
const { invalidPdf } = require("../core/pdf-validation.js");
const { issuesOf } = require("../core/outcomes.js");

/*
 * Turning prepared pages into a PDF in the workspace, and satisfying this
 * code that the PDF is what it asked for before anybody publishes it.
 */

// A structurally valid PDF can still be missing a planned page.
async function verifyEveryPageArrived(job, stagedPath, expected) {
    const found = await job.conversion.pageCount(stagedPath);

    if (found === 0) {
        throw new OperationError(message("pdfPageCountUnverified"));
    }

    if (expected !== null && found !== expected) {
        throw invalidPdf("pdfPageCountMismatch", { found, expected });
    }
}

function observeStagedPdf(publication, staged) {
    try { return publication.facts(staged); }
    catch (error) { throw new Error(message("pdfCandidateChanged"), { cause: error }); }
}

async function inspectWithoutChange(inspect, confirm) {
    try { await inspect(); }
    catch (error) {
        try { confirm(); }
        catch (failure) {
            const Failure = failure instanceof OperationError ? OperationError : IssueError;
            throw new Failure(failure.message, { cause: error,
                issues: [...issuesOf(failure, "validation"), ...issuesOf(error, "validation")] });
        }
        throw error;
    }
    confirm();
}

async function validateObservedPdf(job, stagedPath, expected, { observed, observe }) {
    const verified = { ...observed };
    if (!matchesArtifact(verified, verified)) { throw new Error(message("pdfCandidateChanged")); }
    const confirm = () => {
        if (!matchesArtifact(observe(), verified)) { throw new Error(message("pdfCandidateChanged")); }
    };
    await inspectWithoutChange(() => verifyEveryPageArrived(job, stagedPath, expected), confirm);
    job.progress.phase("progressValidatingPdf");
    confirm();
    await inspectWithoutChange(() => job.conversion.validate(stagedPath), confirm);
    return verified;
}

async function validatePdf(job, stagedPath, expected) {
    job.operations.verifyFile(stagedPath, message("artifactPartialPdf"));
    return await validateObservedPdf(job, stagedPath, expected, { observed: job.publication.facts(stagedPath),
        observe: () => observeStagedPdf(job.publication, stagedPath) });
}

module.exports = { validatePdf, validateObservedPdf };
