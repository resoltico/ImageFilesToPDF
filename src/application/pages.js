"use strict";
const { message } = require("../core/messages.js");
const { SUPPORTED_FORMATS } = require("../core/formats.js");
const { failureIssues, ISSUE } = require("../core/outcomes.js");
const { OperationError, isUserCanceled } = require("../core/errors.js");
const { calculatePlacement, canPassThrough } = require("../core/geometry.js");
const { inspectCaptured } = require("./source-inspection.js");
const { sourceIssue, matchesAdmission, changedSourceIssue } = require("../core/source-policy.js");
const { removeOwned } = require("./owned-cleanup.js");

function damaged(error, path) {
    const issue = { ...sourceIssue("damaged", {}, { message: error.diagnostic?.message ?? error.message, command: error.command ?? "" }), stage: "preparation", source: path };
    const failure = new OperationError(message("fileIssue", { path, reason: issue.message }), { cause: error, issues: [issue] });
    return failure;
}

function requireAdmission(imageFile, captured) {
    if (!matchesAdmission(imageFile.admission, captured)) {
        const issue = changedSourceIssue(imageFile.path, { admitted: imageFile.admission, captured });
        const failure = new OperationError(message("fileIssue", { path: imageFile.path, reason: issue.message }), { issues: [issue] });
        throw failure;
    }
}

function preparationFailure(error, imageFile) {
    if (isUserCanceled(error) || failureIssues(error)[0].code === ISSUE.fault) { throw error; }
    throw damaged(error, imageFile.path);
}

async function inspectInput(job, imageFile, capturedPath) {
    if (!imageFile.admission) { throw new TypeError("Source admission facts are required before capture."); }
    const captured = await job.sources.capture(imageFile.path, capturedPath);
    const source = await inspectCaptured(job, captured, imageFile.path);
    requireAdmission(imageFile, source);
    const placement = calculatePlacement(job.geometry, source);
    const pass = job.settings.imageMetadata !== "strip" && canPassThrough(source, placement);
    try { if (pass) { await job.conversion.checkDecode(captured.path); } }
    catch (error) { preparationFailure(error, imageFile); }
    return { captured, source, placement, pass };
}

async function encodePage(job, imageFile, index, { captured, source, placement, pass }) {
    const extension = SUPPORTED_FORMATS.find((format) => format.family === source.format).pageEncoding === "jpeg" ? "jpg" : "png";
    const path = `${job.workspace}/${index}-page.${extension}`;
    try {
        if (pass) { await job.sources.capture(captured.path, path); }
        else { await job.conversion.prepareImage({ captured, source, page: { path, placement }, settings: job.settings,
            remove: (file) => removeOwned(job, file) }); }
        return { path, placement };
    } catch (error) {
        removeOwned(job, path);
        return preparationFailure(error, imageFile);
    }
}

/** Captures may overlap. Only the ordered consumer creates encoded pages. */
function beginPagePreparation(job, imageFile, index) {
    const capturedPath = `${job.workspace}/input-${index}`;
    let closed = false;
    return {
        ready: inspectInput(job, imageFile, capturedPath),
        finish: (facts) => encodePage(job, imageFile, index, facts),
        close() {
            if (!closed) { closed = true; removeOwned(job, capturedPath); }
        }
    };
}

module.exports = { beginPagePreparation };
