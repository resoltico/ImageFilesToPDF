"use strict";

const { DEFAULT_SETTINGS, PDF_MODE, validateSettings } = require("./settings.js");
const { readTimestamp } = require("./timestamps.js");
const { basename } = require("./paths.js");
const { utf8Length } = require("./utf8.js");
const { issueMessage, issueMessages } = require("./messages.js");
const { OperationError } = require("./errors.js");

const MAX_FILENAME_BYTES = 255;
const PDF_SUFFIX = ".pdf";
const CLI_DEFAULT_SETTINGS = Object.freeze({ ...DEFAULT_SETTINGS, imageMetadata: "strip" });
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

function resolvedDestination(destination, resolve) {
    if (destination.kind === "beside-sources") { return AUTOMATIC_DESTINATION; }
    try { return { kind: destination.kind, path: resolve(destination.path) }; }
    catch { throw invalidRequest([requestIssue("destination-path", "destination.path", "destinationNotLocal")]); }
}

function cliSettings(overrides) {
    if (!overrides || typeof overrides !== "object" || Array.isArray(overrides)) {
        throw invalidRequest(validateSettings(overrides).issues);
    }
    const validated = validateSettings({ ...CLI_DEFAULT_SETTINGS, ...overrides }, "keys");
    if (!validated.settings) { throw invalidRequest(validated.issues); }
    return validated.settings;
}

function requireTimestamp(timestamp) {
    try { return readTimestamp(timestamp); }
    catch (error) {
        throw invalidRequest([{ code: "timestamp", stage: "request", field: "timestamp", params: {}, message: error.message }]);
    }
}

module.exports = { AUTOMATIC_DESTINATION, DESTINATION_MODES, TIMESTAMP_DESTINATION, CLI_DEFAULT_SETTINGS, destinationIssues, resolvedDestination, cliSettings, requireTimestamp, invalidRequest };
