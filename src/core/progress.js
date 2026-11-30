"use strict";
const { message } = require("./messages.js");

const phases = new Set([
    "progressCheckingTools", "progressFindingImages", "progressCheckingAccess", "progressCheckingImages",
    "progressCapturing", "progressPreparing", "progressPrepared", "progressCreatingPdf",
    "progressAssemblingPdf", "progressValidatingPdf", "progressSavingPdf", "progressSaved", "progressFinished"
]);

function isPhase(phase) { return phases.has(phase); }

function progressText({ phase, detail }) {
    const wording = isPhase(phase) ? message(phase) : phase;
    if (!detail) { return { wording, detailText: "" }; }
    const key = Object.hasOwn(detail, "name") ? "progressImage" : "progressCount";
    return { wording, detailText: message(key, detail) };
}
module.exports = { isPhase, progressText };
