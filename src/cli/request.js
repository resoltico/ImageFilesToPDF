"use strict";

const { APP_NAME, VERSION } = require("../core/product.js");
const { DEFAULT_SETTINGS, SETTINGS_SCHEMA, validatePageSettings, presentSettingIssue, numberSettingFromText } = require("../core/settings.js");
const { message: wording, renderDiagnostic } = require("../core/messages.js");
const { displayPath, visibleText } = require("../core/display-path.js");
const { OperationError } = require("../core/errors.js");
const { TIMESTAMP_FORM } = require("../core/timestamps.js");
const { BESIDE_SOURCES, DESTINATIONS, besideSources, pageSettings, requireDestination, invalidRequest } = require("../core/conversion-request.js");
const { PathRefusal, PATH_PROBLEM } = require("../core/path-refusal.js");
const { localPath } = require("../engine/paths.js");
const { readJson } = require("./json-input.js");
const { COMMAND, RUN_LINE, MACHINE_LINE, SETTING_FLAGS, DESTINATION_FLAGS } = require("./grammar.js");
const { REQUEST_VERSION, REQUEST_CONTRACT, SETTINGS_VERSION } = require("./schemas.js");

function settingsHelp(locale) {
    return Object.entries(SETTING_FLAGS).map(([flag, field]) => {
        const rule = SETTINGS_SCHEMA[field];
        const choices = rule.choices?.map(({ value }) => value).join("|");
        const scale = rule.inputScale ?? 1;
        const range = { minimum: String(rule.minimum / scale), maximum: String(rule.maximum / scale), unit: rule.inputUnit ?? "" };
        const rangeId = rule.inputUnit ? "settingsRangeWithUnit" : "settingsRange";
        const values = rule.kind === "integer" ? wording(rangeId, range, undefined, locale) : { color: "RRGGBB or #RRGGBB", choice: choices }[rule.kind];
        const defaultValue = DEFAULT_SETTINGS[field] ?? rule.fallback;
        const params = { flag, values, defaultValue, hint: rule.description ? ` · ${rule.description}` : "" };
        return wording(defaultValue === undefined ? "cliOptionalSettingHelp" : "cliSettingHelp", params);
    }).join("\n");
}

function usage(locale) {
    return wording("cliUsage", { app: APP_NAME, version: VERSION, runLine: RUN_LINE, machineLine: MACHINE_LINE,
        command: COMMAND, modes: DESTINATIONS[BESIDE_SOURCES].modes.join("|"), defaultMode: DEFAULT_SETTINGS.mode,
        timestamp: TIMESTAMP_FORM, settings: settingsHelp(locale) });
}

function requestError(code, field, message) {
    return invalidRequest([{ code, stage: "request", field, params: {}, message }]);
}

function jsonPath(value, field) {
    try { return localPath(value); }
    catch (error) {
        if (!(error instanceof PathRefusal)) { throw error; }
        if ([PATH_PROBLEM.missing, PATH_PROBLEM.unreadable].includes(error.problem)) {
            const params = { path: value };
            const id = error.problem === PATH_PROBLEM.missing ? "jsonFileMissing" : "jsonFileUnreadable";
            throw invalidRequest([{ code: "request-unreadable", stage: "request", field, params,
                messageId: id, message: wording(id, params) }]);
        }
        throw requestError("request-path", field, wording(error.problem === PATH_PROBLEM.fileUrlQualifier ? "fileUrlQualifier" : "cliJsonPath"));
    }
}

function checkInput(value) { return typeof value === "string" && value !== ""; }

function invocation(operation, { inputs, settings, order = "natural", recursive = false, allowPartial = false, destination }) {
    if (!Array.isArray(inputs) || inputs.length === 0 || !inputs.every(checkInput)) {
        throw requestError("request-inputs", "inputs", wording("cliNonemptyInputs"));
    }
    if (!["given", "natural"].includes(order)) { throw requestError("request-order", "order", wording("cliOrder")); }
    if (typeof recursive !== "boolean" || typeof allowPartial !== "boolean") {
        throw requestError("request-type", typeof recursive === "boolean" ? "allowPartial" : "recursive", wording("cliBoolean"));
    }
    const target = requireDestination(destination);
    return { operation, inputItems: inputs, order, recursive, allowPartial, settings, destination: target };
}

function flagSettings(flags) {
    return Object.fromEntries(Object.entries(SETTING_FLAGS).filter(([flag]) => flags.has(flag)).map(([flag, field]) => {
        const raw = flags.get(flag);
        const value = SETTINGS_SCHEMA[field].kind === "integer" ? numberSettingFromText(field, raw) : raw;
        return [field, value];
    }));
}

const FLAGS_BY_FIELD = Object.fromEntries(Object.entries(SETTING_FLAGS).map(([flag, field]) => [field, flag]));

function flagIssue(issue) {
    const rule = SETTINGS_SCHEMA[issue.field];
    if (issue.code !== "integer" || !rule?.inputScale) { return presentSettingIssue(issue, FLAGS_BY_FIELD[issue.field]); }
    const messageParams = { subject: FLAGS_BY_FIELD[issue.field], minimum: rule.minimum / rule.inputScale,
        maximum: rule.maximum / rule.inputScale, unit: rule.inputUnit };
    return { ...issue, messageId: "settingsDecimal", messageParams, message: wording("settingsDecimal", messageParams) };
}

function settingsFileIssue(issue, path) {
    if (path === undefined) { return issue; }
    if (Object.hasOwn(issue.params, "path")) { return { ...issue, stage: "settings" }; }
    const detail = renderDiagnostic(issue, displayPath);
    const messageParams = { path, detail: issue.messageId ? detail : visibleText(detail) };
    return { ...issue, stage: "settings", params: messageParams, messageParams, messageId: "settingsFileIssue",
        message: wording("settingsFileIssue", messageParams) };
}

function fileSettingsOf(record) {
    const version = String(SETTINGS_VERSION);
    if (!Object.hasOwn(record, "schemaVersion") || !Object.hasOwn(record, "settings")) {
        throw requestError("settings-envelope", "settings", wording("settingsFileEnvelope", { version }));
    }
    if (record.schemaVersion !== SETTINGS_VERSION) {
        throw requestError("settings-version", "schemaVersion", wording("settingsFileVersion", { version }));
    }
    const extra = Object.keys(record).find((key) => key !== "schemaVersion" && key !== "settings");
    if (extra !== undefined) {
        throw requestError("settings-field", extra, wording("settingsFileField", { field: JSON.stringify(extra) }));
    }
    return record.settings;
}

async function settingsFrom(file, signal) {
    try { return fileSettingsOf(await readJson(jsonPath(file, "settings"), "settings", signal)); }
    catch (error) {
        if (!(error instanceof OperationError)) { throw error; }
        throw invalidRequest(error.issues.map((issue) => settingsFileIssue(issue, file)));
    }
}

function readSettings(fileSettings, argvSettings, file) {
    const fromFile = validatePageSettings(fileSettings, true);
    const fromFlags = validatePageSettings(argvSettings, true);
    const issues = [
        ...fromFile.issues.map((issue) => settingsFileIssue(presentSettingIssue(issue, JSON.stringify(issue.field), true), file)),
        ...fromFlags.issues.map(flagIssue)
    ];
    if (issues.length > 0) { throw invalidRequest(issues); }
    const effective = validatePageSettings({ ...pageSettings(DEFAULT_SETTINGS), ...fromFile.settings, ...fromFlags.settings });
    if (!effective.settings) { throw invalidRequest(effective.issues); }
    return effective.settings;
}

async function machineInvocation(command, signal) {
    const request = await readJson(command.file === "-" ? null : jsonPath(command.file, "request"), "request", signal);
    if (request.schemaVersion !== REQUEST_VERSION) {
        throw requestError("request-version", "schemaVersion", wording("requestSchemaVersion", { version: String(REQUEST_VERSION) }));
    }
    if (request.contract !== REQUEST_CONTRACT) {
        throw requestError("request-contract", "contract", wording("requestContract", { contract: REQUEST_CONTRACT }));
    }
    const fields = ["schemaVersion", "contract", "inputs", "destination", "settings", "order", "recursive", "allowPartial"];
    const unknown = Object.keys(request).find((key) => !fields.includes(key));
    if (unknown !== undefined) { throw requestError("request-field", unknown, wording("requestUnknownField", { field: visibleText(JSON.stringify(unknown)) })); }
    requireDestination(request.destination);
    const settings = readSettings(request.settings === undefined ? {} : request.settings, {});
    return { ...invocation(command.operation, { ...request, settings }), verifiedPathText: true };
}

async function humanInvocation(command, signal) {
    const { flags } = command;
    const file = flags.get("--settings");
    const settings = file === undefined ? {} : await settingsFrom(file, signal);
    const kind = DESTINATION_FLAGS[command.destination];
    const resolved = readSettings(settings, flagSettings(flags), file);
    const mode = flags.get("--mode");
    const timestamp = flags.get("--timestamp");
    const destination = kind === BESIDE_SOURCES ? besideSources(mode ?? DEFAULT_SETTINGS.mode, timestamp)
        : { kind, path: flags.get(command.destination), ...(mode === undefined ? {} : { mode }), ...(timestamp === undefined ? {} : { timestamp }) };
    return invocation(command.operation, {
        inputs: command.inputItems, settings: resolved,
        destination,
        order: flags.get("--order"), recursive: flags.has("--recursive"), allowPartial: flags.has("--allow-partial")
    });
}

function cliInvocation(command, signal) {
    if (command.problem) {
        throw requestError("usage", "arguments", command.machine ? command.problem : wording("cliUsageHint", { problem: command.problem, command: COMMAND }));
    }
    return command.machine ? machineInvocation(command, signal) : humanInvocation(command, signal);
}

async function validateSettingsFile(file, signal) { return readSettings(await settingsFrom(file, signal), {}, file); }

module.exports = { cliInvocation, usage, validateSettingsFile };
