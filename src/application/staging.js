"use strict";
const { message } = require("../core/messages.js");
const { matchesArtifact } = require("../core/artifacts.js");
const { IssueError, OperationError } = require("../core/errors.js");
const { issuesOf } = require("../core/outcomes.js");

/*
 * Turning prepared pages into a PDF in the workspace, and satisfying this
 * code that the PDF is what it asked for before anybody publishes it.
 */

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

async function validateObservedPdf(job, stagedPath, expected, { observed, observe, expectation = null }) {
    const verified = { ...observed };
    if (!matchesArtifact(verified, verified)) { throw new Error(message("pdfCandidateChanged")); }
    const confirm = () => {
        if (!matchesArtifact(observe(), verified)) { throw new Error(message("pdfCandidateChanged")); }
    };
    job.progress.phase("progressValidatingPdf");
    confirm();
    await inspectWithoutChange(async () => {
        const found = await job.operations.readPdf(stagedPath, verified, expectation, (pages) => { verified.pageFacts = pages; });
        if (expected !== null && found !== expected) {
            throw new OperationError(message("pdfPageCountMismatch", { found, expected }));
        }
    }, confirm);
    return verified;
}

async function validatePdf(job, stagedPath, expected, expectation) {
    job.operations.verifyFile(stagedPath, message("artifactPartialPdf"));
    return await validateObservedPdf(job, stagedPath, expected, { observed: job.publication.facts(stagedPath),
        observe: () => observeStagedPdf(job.publication, stagedPath), expectation });
}

module.exports = { validatePdf, validateObservedPdf };
