"use strict";
const { message } = require("../core/messages.js");
const { registerArtifact, matchesArtifact } = require("../core/artifacts.js");
const { IssueError, OperationError } = require("../core/errors.js");
const { issuesOf } = require("../core/outcomes.js");

/*
 * Turning prepared pages into a PDF in the workspace, and satisfying this
 * code that the PDF is what it asked for before anybody publishes it.
 */

function partPdfPath(staged, index) { return `${staged}.part-${index}.pdf`; }

function importSettings(job, placement) {
    return { geometry: job.geometry, placement, background: job.settings.background };
}

async function importBatch(job, stagedPath, pages, placement) {
    const parts = job.parts.get(stagedPath);
    const path = partPdfPath(stagedPath, parts.length);
    registerArtifact(job.artifacts, path);
    await job.conversion.importPages(path, pages, importSettings(job, placement));
    parts.push(path);
}

/*
 * Structural validity does not establish page completeness. Every import,
 * including a single-page or single-batch import, must contain exactly the
 * prepared pages before publication can claim an output filename.
 */
async function verifyEveryPageArrived(job, stagedPath, expected) {
    const found = await job.conversion.pageCount(stagedPath);

    if (found === 0) {
        throw new OperationError(message("pdfPageCountUnverified"));
    }

    if (found !== expected) {
        throw new OperationError(
            message("pdfPageCountMismatch", { found, expected })
        );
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

module.exports = { partPdfPath, importBatch, validatePdf, importSettings };
