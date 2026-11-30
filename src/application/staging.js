"use strict";
const { message } = require("../core/messages.js");
const { registerArtifact } = require("../core/artifacts.js");
const { OperationError } = require("../core/errors.js");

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

async function validatePdf(job, stagedPath, expected) {
    job.operations.verifyFile(stagedPath, message("artifactPartialPdf"));
    await verifyEveryPageArrived(job, stagedPath, expected);
    job.progress.phase("progressValidatingPdf");
    await job.conversion.validate(stagedPath);
}

module.exports = { partPdfPath, importBatch, validatePdf, importSettings };
