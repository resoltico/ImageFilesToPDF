"use strict";

const { DEFAULT_SETTINGS, PDF_MODE, validateSettings } = require("./settings.js");
const { readTimestamp } = require("./timestamps.js");
const { basename } = require("./paths.js");
const { utf8Length } = require("./utf8.js");
const { issueMessage, issueMessages } = require("./messages.js");
const { OperationError } = require("./errors.js");
const { PathRefusal, PATH_PROBLEM } = require("./path-refusal.js");

const MAX_FILENAME_BYTES = 255;
const PDF_SUFFIX = ".pdf";
const AUTOMATIC_DESTINATION = Object.freeze({ kind: "beside-sources" });

const DESTINATION_MODES = Object.freeze({ file: PDF_MODE.combined, directory: PDF_MODE.separate });
const TIMESTAMP_DESTINATION = Object.freeze({ kind: AUTOMATIC_DESTINATION.kind, mode: PDF_MODE.combined });

function requestIssue(code, field, id, params) {
    return { ...issueMessage(code, "request", id, params), field };
}

function invalidRequest(issues) {
    return new OperationError(issueMessages(issues), { issues });
}

function destinationIssues(settings, destination, timestamp) {
    const issues = [];
    const requiredMode = DESTINATION_MODES[destination.kind];
    if (requiredMode && settings.mode !== requiredMode) {
        issues.push(requestIssue("destination-mode", "destination", "destinationModeMismatch"));
    }
    if (destination.kind === "file") {
        const name = basename(destination.path);
        if (destination.path.endsWith("/") || name.length <= PDF_SUFFIX.length || !name.toLowerCase().endsWith(PDF_SUFFIX) ||
            utf8Length(name) > MAX_FILENAME_BYTES) {
            issues.push(requestIssue("destination-filename", "destination.path", "destinationFileRequired"));
        }
    }
    if (timestamp !== undefined && (settings.mode !== TIMESTAMP_DESTINATION.mode || destination.kind !== TIMESTAMP_DESTINATION.kind)) {
        issues.push(requestIssue("destination-timestamp", "timestamp", "destinationTimestampMismatch"));
    }
    return issues;
}

async function resolvedDestination(destination, resolve) {
    if (destination.kind === "beside-sources") { return AUTOMATIC_DESTINATION; }
    try { return { kind: destination.kind, path: await resolve(destination.path) }; }
    catch (error) {
        if (!(error instanceof PathRefusal)) { throw error; }
        const wording = {
            [PATH_PROBLEM.syntax]: "destinationNotLocal",
            [PATH_PROBLEM.missing]: "destinationComponentMissing",
            [PATH_PROBLEM.unreadable]: "destinationComponentUnreadable",
            [PATH_PROBLEM.link]: "destinationComponentUnverified",
            [PATH_PROBLEM.unexaminable]: "destinationComponentUnverified"
        };
        throw invalidRequest([requestIssue("destination-path", "destination.path", wording[error.problem], { path: destination.path })]);
    }
}

function resolveSettings(destination, ...layers) {
    const requiredMode = DESTINATION_MODES[destination.kind];
    const validated = layers.map((layer) => validateSettings(layer, "keys", true));
    const issues = validated.flatMap((layer) => layer.issues);
    if (requiredMode && validated.some((layer) => Object.hasOwn(layer.settings ?? {}, "mode"))) {
        issues.push(requestIssue("destination-mode", "mode", "destinationModeInferred"));
    }
    if (issues.length > 0) { throw invalidRequest(issues); }
    return Object.assign({}, DEFAULT_SETTINGS, ...validated.map(({ settings }) => settings), requiredMode ? { mode: requiredMode } : {});
}

function requireTimestamp(timestamp) {
    try { return readTimestamp(timestamp); }
    catch (error) {
        throw invalidRequest([{ code: "timestamp", stage: "request", field: "timestamp", params: {}, message: error.message }]);
    }
}

module.exports = { AUTOMATIC_DESTINATION, DESTINATION_MODES, TIMESTAMP_DESTINATION, destinationIssues, resolvedDestination, resolveSettings, requireTimestamp, invalidRequest };
