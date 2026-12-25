"use strict";
const { message } = require("../core/messages.js");
const { SUPPORTED_FORMATS } = require("../core/formats.js");
const { failureIssues, hasFatalIssue, issuesOf } = require("../core/outcomes.js");
const { OperationError, isUserCanceled, diagnosticText, commandOf } = require("../core/errors.js");
const { calculatePageGeometry, calculatePlacement, canPassThrough } = require("../core/geometry.js");
const { verifiedCapture } = require("./source-inspection.js");
const { sourceIssue, sourceColor, matchesAdmission, changedSourceIssue } = require("../core/source-policy.js");
const { pngCicpKind } = require("../core/png-count.js");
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

function verifyPage(job, imageFile, { captured, facts }) {
    const source = verifiedCapture(captured, facts, imageFile.path);
    requireAdmission(imageFile, source);
    const geometry = job.settings.orientation === "Auto" ? calculatePageGeometry(job.settings, source) : job.geometry;
    const placement = calculatePlacement(geometry, source, job.settings);
    const pass = job.settings.imageMetadata !== "strip" && canPassThrough(source, placement);
    return { captured, source, geometry, placement, pass };
}

async function encodePage(job, imageFile, index, { captured, source, geometry, placement }) {
    const { pageEncoding: encoding } = SUPPORTED_FORMATS.find((format) => format.family === source.format);
    const extension = encoding === "jpeg" ? "jpg" : "png";
    const path = `${job.workspace}/${index}-page.${extension}`;
    try {
        const raster = await job.conversion.prepareImage({ captured, source, page: { path, placement, encoding }, settings: job.settings,
            remove: (file) => removeOwned(job, file) });
        const interpretation = sourceColor(source);
        const pngSignal = source.format === "PNG" ? pngCicpKind(source.pngCicp) : null;
        const cicpOperation = pngSignal === "hdr" ? "hdr-to-sdr-hard-clipping" : "cicp-to-srgb";
        const colorOperation = interpretation === "cicp" ? cicpOperation : raster.colorOperation ?? null;
        return { path, geometry, placement, encoding, ...raster, treatment: {
            embedding: "re-encoded", interpretation, colorOperation, jpegMetadata: source.jpegMetadata,
            format: source.format, decoderLayout: source.interpretation, decoderSampleFormat: source.sampleFormat,
            iccReportedByDecoder: source.icc ?? null, pngSignal,
            ...(source.format === "HEIF" ? { heifContainer: source.heifColor, heifDecoder: source.heifDecoder ?? null,
                heifCodecSignal: "unexamined" } : {}),
            ...(encoding === "jpeg" ? { quality: job.settings.quality } : {}),
            ...(placement.crop ? { crop: placement.crop } : {})
        } };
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
        async finish(verified) {
            job.sources.verifyCaptured(verified.captured);
            if (verified.pass) {
                try { await job.conversion.checkDecode(verified.captured.path, verified.source); }
                catch (error) { preparationFailure(error, imageFile); }
                job.sources.verifyCaptured(verified.captured);
                job.operations.checkpoint();
                ownsCapture = false;
                return { path: capturedPath, geometry: verified.geometry, placement: verified.placement, encoding: "jpeg",
                    primaryEnd: verified.source.primaryEnd, hasSourceMetadata: true, treatment: {
                        embedding: "unchanged-primary-jpeg", interpretation: sourceColor(verified.source), colorOperation: null, format: "JPEG",
                        decoderLayout: verified.source.interpretation, decoderSampleFormat: verified.source.sampleFormat,
                        iccReportedByDecoder: verified.source.icc ?? null, pngSignal: null, jpegMetadata: verified.source.jpegMetadata
                    } };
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
