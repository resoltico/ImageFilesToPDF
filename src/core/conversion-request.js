"use strict";

const { DEFAULT_SETTINGS, PDF_MODE } = require("./settings.js");
const { readTimestamp, TIMESTAMP_FORM } = require("./timestamps.js");
const { basename } = require("./paths.js");
const { utf8Length } = require("./utf8.js");
const { issueMessage, issueMessages } = require("./messages.js");
const { OperationError } = require("./errors.js");
const { PathRefusal, PATH_PROBLEM, PATH_COMPONENT_MESSAGES } = require("./path-refusal.js");
const { MAX_FILENAME_UNITS } = require("./limits.js");

const PDF_SUFFIX = ".pdf";
const BESIDE_SOURCES = "beside-sources";
const DESTINATIONS = Object.freeze({
    file: { mode: PDF_MODE.combined, flag: "--output", form: ["folder", "filename"] },
    directory: { mode: PDF_MODE.separate, flag: "--output-dir", form: ["path"] },
    [BESIDE_SOURCES]: { flag: "--beside-sources", modes: Object.values(PDF_MODE), timestampMode: PDF_MODE.combined }
});

function besideSources(mode, timestamp) {
    return { kind: BESIDE_SOURCES, mode: mode ?? DEFAULT_SETTINGS.mode, ...(timestamp === undefined ? {} : { timestamp }) };
}

const AUTOMATIC_DESTINATION = Object.freeze(besideSources());

function pageSettings(settings) {
    return Object.fromEntries(Object.entries(settings).filter(([field]) => field !== "mode"));
}

function modeFor(destination) { return DESTINATIONS[destination?.kind]?.mode ?? destination?.mode; }

function requestIssue(code, field, id, params) {
    return { ...issueMessage(code, "request", id, params), field };
}

const DESTINATION_PATH_ISSUES = {
    [PATH_PROBLEM.syntax]: ["destination-path", "request", "destinationNotLocal"],
    [PATH_PROBLEM.fileUrlQualifier]: ["destination-path", "request", "fileUrlQualifier"],
    [PATH_PROBLEM.invalidCharacters]: ["invalid-path-characters", "request", "destinationInvalidCharacters"],
    [PATH_PROBLEM.missing]: ["destination-missing", "request", "destinationComponentMissing"],
    [PATH_PROBLEM.notDirectory]: ["destination-not-folder", "request", "destinationNotDirectory"],
    [PATH_PROBLEM.unreadable]: ["destination-unreadable", "planning", "destinationComponentUnreadable"],
    [PATH_PROBLEM.inUse]: ["destination-in-use", "planning", "fileInUse"],
    [PATH_PROBLEM.readOnly]: ["destination-read-only", "planning", "destinationReadOnly"],
    [PATH_PROBLEM.notWritable]: ["destination-denied", "planning", "destinationDenied"],
    [PATH_PROBLEM.link]: ["destination-path", "request", "destinationComponentUnverified"],
    [PATH_PROBLEM.unexaminable]: ["destination-unavailable", "planning", "destinationUnavailable"]
};

function destinationPathIssue(problem, path) {
    const [code, stage, wording] = Object.hasOwn(PATH_COMPONENT_MESSAGES, problem)
        ? [problem, "request", PATH_COMPONENT_MESSAGES[problem]] : DESTINATION_PATH_ISSUES[problem];
    const params = { path: path.replace(/(?<=\/[^/]+)\/$/u, "") };
    return stage === "request" ? requestIssue(code, "destination.path", wording, params) : issueMessage(code, stage, wording, params);
}

function invalidRequest(issues) {
    return new OperationError(issueMessages(issues), { issues });
}

function requireTimestamp(timestamp) {
    try { return readTimestamp(timestamp); }
    catch (error) {
        throw invalidRequest([{ code: "timestamp", stage: "request", field: "destination.timestamp", params: {}, message: error.message }]);
    }
}

function nonempty(value) { return typeof value === "string" && value !== ""; }
function requiredDestinationFields(value, draft) {
    return draft ? DESTINATIONS[value.kind].form : ["path"];
}

function destinationIssue(value, draft) {
    if (typeof value?.kind !== "string" || !Object.hasOwn(DESTINATIONS, value.kind)) {
        return requestIssue("request-destination", "destination", "destinationIntentRequired");
    }
    const { modes, timestampMode } = DESTINATIONS[value.kind];
    const fields = modes ? ["mode", "timestamp"] : requiredDestinationFields(value, draft);
    if (modes ? !modes.includes(value.mode) : Object.hasOwn(value, "mode")) {
        return requestIssue("destination-mode", "destination.mode", modes ? "destinationModeChoice" : "destinationModeInferred");
    }
    if (Object.hasOwn(value, "timestamp")) {
        if (!modes || value.mode !== timestampMode) {
            return requestIssue("destination-timestamp", "destination.timestamp", "destinationTimestampMismatch");
        }
        if (!nonempty(value.timestamp)) {
            return requestIssue("timestamp", "destination.timestamp", "timestampInvalid", { form: TIMESTAMP_FORM });
        }
    }
    const unknown = Object.keys(value).find((field) => field !== "kind" && !fields.includes(field));
    if (unknown !== undefined) {
        const field = `destination.${unknown}`;
        return requestIssue("request-field", field, "requestUnknownField", { field: JSON.stringify(field) });
    }
    if (!modes) {
        const missing = fields.find((field) => draft && field === "filename" ? typeof value[field] !== "string" : !nonempty(value[field]));
        if (missing !== undefined) { return requestIssue("destination-path", `destination.${missing}`, "destinationPathRequired"); }
    }
    return null;
}

function validDestination(value, draft = false) { return destinationIssue(value, draft) === null; }

function requireDestination(value, draft = false) {
    const issue = destinationIssue(value, draft);
    if (issue) { throw invalidRequest([issue]); }
    return Object.hasOwn(value, "timestamp")
        ? besideSources(value.mode, requireTimestamp(value.timestamp)) : value;
}

function validFilename(name) {
    return name.length > PDF_SUFFIX.length && name.toLowerCase().endsWith(PDF_SUFFIX) &&
        !/[/\p{Cs}]/u.test(name) && !name.includes("\0");
}

function destinationIssues(destination, measure = utf8Length) {
    if (destination.kind !== "file") { return []; }
    const name = basename(destination.path);
    if (destination.path.endsWith("/") || !validFilename(name)) {
        return [requestIssue("destination-filename", "destination.path", "destinationFileRequired")];
    }
    return measure(name) > MAX_FILENAME_UNITS ? [destinationPathIssue(PATH_PROBLEM.nameTooLong, name)] : [];
}

async function resolvedDestination(value, resolve, draft = false, measure = utf8Length) {
    const destination = requireDestination(value, draft);
    if (destination.kind === BESIDE_SOURCES) { return destination; }
    let { path } = destination;
    if (draft && destination.kind === "file") {
        if (!validFilename(destination.filename) || /\p{Cc}/u.test(destination.filename)) {
            throw invalidRequest([requestIssue("destination-filename", "filename", "destinationFileRequired")]);
        }
        if (measure(destination.filename) > MAX_FILENAME_UNITS) {
            throw invalidRequest([requestIssue(PATH_PROBLEM.nameTooLong, "filename", PATH_COMPONENT_MESSAGES[PATH_PROBLEM.nameTooLong],
                { path: destination.filename })]);
        }
        // Resolve the folder first so URL syntax can never reinterpret literal filename bytes.
        const folder = await resolvedDestination({ kind: "directory", path: destination.folder }, resolve);
        path = `${folder.path.replace(/\/+$/u, "")}/${destination.filename}`;
    }
    try { return { kind: destination.kind, path: await resolve(path, destination.kind) }; }
    catch (error) {
        if (!(error instanceof PathRefusal)) { throw error; }
        throw invalidRequest([destinationPathIssue(error.problem, error.component ?? path)]);
    }
}

module.exports = { AUTOMATIC_DESTINATION, BESIDE_SOURCES, DESTINATIONS, besideSources, modeFor, pageSettings, validDestination, requireDestination,
    destinationIssues, destinationPathIssue, resolvedDestination, invalidRequest };
