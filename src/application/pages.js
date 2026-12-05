"use strict";
const { message } = require("../core/messages.js");
const { SUPPORTED_FORMATS } = require("../core/formats.js");
const { failureIssues, hasFatalIssue, issuesOf } = require("../core/outcomes.js");
const { OperationError, isUserCanceled, diagnosticText, commandOf } = require("../core/errors.js");
const { calculatePlacement, canPassThrough } = require("../core/geometry.js");
const { verifiedCapture } = require("./source-inspection.js");
const { sourceIssue, matchesAdmission, changedSourceIssue } = require("../core/source-policy.js");
const { removeOwned } = require("./owned-cleanup.js");

function requireAdmission(imageFile, captured) {
    if (!matchesAdmission(imageFile.admission, captured)) {
        const issue = changedSourceIssue(imageFile.path, { admitted: imageFile.admission, captured });
        const failure = new OperationError(message("fileIssue", { path: imageFile.path, reason: issue.message }), { issues: [issue] });
        throw failure;
    }
}

function preparationFailure(error, imageFile) {
    if (isUserCanceled(error) || hasFatalIssue(failureIssues(error))) { throw error; }
    const details = { message: diagnosticText(error), command: commandOf(error) };
    const [reported] = issuesOf(error, "preparation");
    const issue = error.evidence === "damaged-source"
        ? { ...sourceIssue("damaged", {}, details), stage: "preparation", source: imageFile.path }
        : { ...reported, source: imageFile.path, diagnostic: { ...reported.diagnostic, ...details } };
    throw new OperationError(message("fileIssue", { path: imageFile.path, reason: issue.message }), { cause: error, issues: [issue] });
}

async function verifyPage(job, imageFile, { captured, facts }) {
    const source = verifiedCapture(captured, facts, imageFile.path);
    requireAdmission(imageFile, source);
    const placement = calculatePlacement(job.geometry, source);
    const pass = job.settings.imageMetadata !== "strip" && canPassThrough(source, placement);
    if (pass) {
        try { await job.conversion.checkDecode(captured.path, source); }
        catch (error) { preparationFailure(error, imageFile); }
        job.sources.verifyCaptured(captured);
    }
    return { captured, source, placement, pass };
}

async function encodePage(job, imageFile, index, { captured, source, placement }) {
    const extension = SUPPORTED_FORMATS.find((format) => format.family === source.format).pageEncoding === "jpeg" ? "jpg" : "png";
    const path = `${job.workspace}/${index}-page.${extension}`;
    try {
        await job.conversion.prepareImage({ captured, source, page: { path, placement }, settings: job.settings,
            remove: (file) => removeOwned(job, file) });
        return { path, placement, encoding: extension === "jpg" ? "jpeg" : "png" };
    } catch (error) {
        removeOwned(job, path);
        return preparationFailure(error, imageFile);
    }
}

/** A slot owns its capture until the ordered page queue takes a verified JPEG. */
function beginPagePreparation(job, imageFile, index) {
    if (!imageFile.admission) { throw new TypeError("Source admission facts are required before capture."); }
    const extension = imageFile.admission.image.format === "JPEG" ? ".jpg" : "";
    const capturedPath = `${job.workspace}/input-${index}${extension}`;
    let ownsCapture = true;
    return {
        ready: Promise.resolve().then(() => job.sources.capture(imageFile.path, capturedPath, imageFile.admission)),
        verify: ({ capture, facts }) => verifyPage(job, imageFile, { captured: capture, facts }),
        finish(verified) {
            job.sources.verifyCaptured(verified.captured);
            if (verified.pass) {
                ownsCapture = false;
                const { primaryEnd } = verified.source;
                return Promise.resolve({ path: capturedPath, placement: verified.placement, encoding: "jpeg",
                    ...(primaryEnd === undefined ? {} : { primaryEnd }) });
            }
            return encodePage(job, imageFile, index, verified);
        },
        close() {
            if (ownsCapture) {
                ownsCapture = false;
                removeOwned(job, capturedPath);
            }
        }
    };
}

module.exports = { beginPagePreparation };
