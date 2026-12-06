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

    if (found !== expected) {
        throw invalidPdf("pdfPageCountMismatch", { found, expected });
    }
}

function requireCandidate(job, staged, expected) {
    try {
        if (matchesArtifact(job.publication.facts(staged), expected)) { return; }
    } catch (error) { throw new Error(message("pdfCandidateChanged"), { cause: error }); }
    throw new Error(message("pdfCandidateChanged"));
}

async function inspectWithoutChange(inspect, confirm) {
    try { await inspect(); }
    catch (error) {
        try { confirm(); }
        catch (failure) {
            throw new IssueError(failure.message, { cause: error,
                issues: [...issuesOf(failure, "validation"), ...issuesOf(error, "validation")] });
        }
        throw error;
    }
    confirm();
}

async function validatePdf(job, stagedPath, expected) {
    job.operations.verifyFile(stagedPath, message("artifactPartialPdf"));
    const verified = { ...job.publication.facts(stagedPath) };
    if (!matchesArtifact(verified, verified)) { throw new Error(message("pdfCandidateChanged")); }
    const confirm = () => requireCandidate(job, stagedPath, verified);
    await inspectWithoutChange(() => verifyEveryPageArrived(job, stagedPath, expected), confirm);
    job.progress.phase("progressValidatingPdf");
    confirm();
    await inspectWithoutChange(() => job.conversion.validate(stagedPath), confirm);
    return verified;
}

module.exports = { validatePdf };
