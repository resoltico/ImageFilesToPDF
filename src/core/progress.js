"use strict";
const { message } = require("./messages.js");
const { displayPath } = require("./display-path.js");

const phases = new Set([
    "progressCheckingTools", "progressFindingImages", "progressCheckingAccess", "progressCheckingImages",
    "progressCapturing", "progressPreparing", "progressPrepared", "progressCreatingPdf",
    "progressAssemblingPdf", "progressValidatingPdf", "progressSavingPdf", "progressSaved", "progressFinished"
]);

function isPhase(phase) { return phases.has(phase); }

function progressText({ phase, detail }, renderPath = displayPath) {
    const wording = isPhase(phase) ? message(phase) : phase;
    if (!detail) { return { wording, detailText: "" }; }
    const detailText = Object.hasOwn(detail, "name")
        ? message("progressImage", { ...detail, name: renderPath(detail.name) }) : message("progressCount", detail);
    return { wording, detailText };
}
module.exports = { isPhase, progressText };
