"use strict";
const { utf8Length, truncateName } = require("./utf8.js");
const { dirname, fileStem, sanitizeFilename } = require("./paths.js");
const { MAX_FILENAME_UNITS } = require("./limits.js");
const { readTimestamp } = require("./timestamps.js");
const MAXIMUM_SUFFIX = 10000;
const COLLISION_RESERVE_UNITS = 5;
const EXTENSION = ".pdf";
const RECOVERED_PDF_NAME = "Recovered PDF.pdf";

function outputNameForCombined(timestamp) {
    const text = readTimestamp(timestamp);
    const yearEnd = 4;
    const monthEnd = 6;
    const dayEnd = 8;
    const hourStart = 9;
    const hourEnd = 11;
    const minuteEnd = 13;
    return `Images ${text.slice(0, yearEnd)}-${text.slice(yearEnd, monthEnd)}-${text.slice(monthEnd, dayEnd)} at ` +
        `${text.slice(hourStart, hourEnd)}.${text.slice(hourEnd, minuteEnd)}.${text.slice(minuteEnd)}.pdf`;
}

function boundedStem(stem, measure) {
    const budget = MAX_FILENAME_UNITS - measure(EXTENSION) - COLLISION_RESERVE_UNITS;
    // Sanitizing a stem that was already sanitized and kept whole changes nothing.
    return sanitizeFilename(truncateName(stem, Math.max(budget, 0), measure));
}

function outputNameForSeparate(record, measure = utf8Length) {
    return `${boundedStem(sanitizeFilename(fileStem(record.originalName)), measure)}${EXTENSION}`;
}

function stemOf(path) {
    if (path.slice(-EXTENSION.length).toLowerCase() !== EXTENSION) { throw new Error(`Cannot generate a unique PDF path for: ${path}`); }
    return path.slice(0, -EXTENSION.length);
}

/** Existing entries are never replaced; exclusive publication applies every suffix. */
function collisionPath(initialPath, attempt, measure = utf8Length) {
    if (attempt === 1) { return initialPath; }
    const directory = dirname(initialPath);
    const stem = stemOf(initialPath).slice(directory.length);
    const suffix = ` ${attempt}${initialPath.slice(-EXTENSION.length)}`;
    const shortened = truncateName(stem, MAX_FILENAME_UNITS - measure(suffix), measure);
    return `${directory}${shortened || "image"}${suffix}`;
}

function stagedPdfPath(workspace, token) { return `${workspace}/staged-${sanitizeFilename(String(token))}.pdf`; }
module.exports = { collisionPath, MAXIMUM_SUFFIX, RECOVERED_PDF_NAME, outputNameForCombined, outputNameForSeparate, stagedPdfPath };
