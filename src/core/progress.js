"use strict";
const { message } = require("./messages.js");
const { displayPath } = require("./display-path.js");

const phases = new Set([
    "progressCheckingTools", "progressFindingImages", "progressCheckingAccess", "progressCheckingImages",
    "progressCapturing", "progressPreparing", "progressPrepared", "progressCreatingPdf",
    "progressAssemblingPdf", "progressValidatingPdf", "progressSavingPdf", "progressSaved", "progressFinished"
]);

function isPhase(phase) { return phases.has(phase); }

function progressText({ phase, detail }, renderPath = displayPath, locale = undefined) {
    const wording = isPhase(phase) ? message(phase, {}, renderPath, locale) : phase;
    if (!detail) { return { wording, detailText: "" }; }
    const detailText = Object.hasOwn(detail, "name")
        ? message("progressImage", { ...detail, name: renderPath(detail.name) }, renderPath, locale) : message("progressCount", detail, renderPath, locale);
    return { wording, detailText };
}
module.exports = { isPhase, progressText };
