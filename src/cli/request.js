"use strict";

const { APP_NAME, VERSION } = require("../core/product.js");
const { DEFAULT_SETTINGS, SETTINGS_SCHEMA, SETTINGS_FIELDS, validateSettings, presentSettingIssue } = require("../core/settings.js");
const { message: wording } = require("../core/messages.js");
const { TIMESTAMP_FORM } = require("../core/timestamps.js");
const { BESIDE_SOURCES, DESTINATIONS, besideSources, pageSettings, requireDestination, invalidRequest } = require("../core/conversion-request.js");
const { PathRefusal } = require("../core/path-refusal.js");
const { localPath } = require("../engine/paths.js");
const { readJson } = require("./json-input.js");
const { COMMAND, RUN_LINE, MACHINE_LINE, SETTING_FLAGS, DESTINATION_FLAGS } = require("./grammar.js");
const { REQUEST_VERSION, REQUEST_CONTRACT } = require("./schemas.js");

function settingsHelp(locale) {
    return Object.entries(SETTING_FLAGS).filter(([, field]) => field !== "mode").map(([flag, field]) => {
        const rule = SETTINGS_SCHEMA[field];
        const choices = rule.choices?.map(({ value }) => value).join("|");
        const values = rule.kind === "integer" ? wording("settingsRange", rule, undefined, locale) : { color: "RRGGBB", choice: choices }[rule.kind];
        const defaultValue = DEFAULT_SETTINGS[field];
        return `  ${flag} ${values} (default ${defaultValue})${rule.description ? ` · ${rule.description}` : ""}`;
    }).join("\n");
}

function usage(locale) {
    return `${APP_NAME} ${VERSION}

Usage
  ${RUN_LINE}
  ${MACHINE_LINE}
  ${COMMAND} machine schema <request|result>
  ${COMMAND} --help or --version

Choose one destination
  --output FILE.pdf         Combined PDF at the exact filename
  --output-dir DIRECTORY    Separate PDFs in an existing directory
  --beside-sources          Automatic placement and numbered filenames when needed
  --mode ${DESTINATIONS[BESIDE_SOURCES].modes.join("|")} (default ${DEFAULT_SETTINGS.mode}) · Only with --beside-sources (also accepted in settings)

Options
  --order given|natural     Natural full-path order by default. Given order requires files.
  --recursive               Include descendants of selected folders
  --allow-partial           Proceed with admitted images if some inputs are refused
  --settings FILE           Read page settings before applying flags
  --timestamp ${TIMESTAMP_FORM}  Combined naming beside sources
${settingsHelp(locale)}

Enter numeric options without grouping separators.

Examples
  ${COMMAND} convert --output "annex photos.pdf" --order given -- front.jpg -rear.jpg
  ${COMMAND} plan --output-dir converted "Trip photos"
`;
}

function requestError(code, field, message) {
    return invalidRequest([{ code, stage: "request", field, params: {}, message }]);
}

function jsonPath(value, field) {
    try { return localPath(value); }
    catch (error) {
        if (!(error instanceof PathRefusal)) { throw error; }
        throw requestError("request-path", field, "The JSON file must use a local path or file URL with verifiable directory components.");
    }
}

function checkInput(value) { return typeof value === "string" && value !== ""; }

function invocation(operation, { inputs, settings = {}, order = "natural", recursive = false, allowPartial = false, destination }) {
    if (!Array.isArray(inputs) || inputs.length === 0 || !inputs.every(checkInput)) {
        throw requestError("request-inputs", "inputs", "Provide at least one nonempty input path.");
    }
    if (!["given", "natural"].includes(order)) { throw requestError("request-order", "order", "Choose given or natural order."); }
    if (typeof recursive !== "boolean" || typeof allowPartial !== "boolean") {
        throw requestError("request-type", typeof recursive === "boolean" ? "allowPartial" : "recursive", "Use a JSON boolean.");
    }
    const target = requireDestination(destination);
    return { operation, inputItems: inputs, order, recursive, allowPartial, settings, destination: target };
}

function flagSettings(flags) {
    return Object.fromEntries(Object.entries(SETTING_FLAGS).filter(([flag]) => flags.has(flag)).map(([flag, field]) => {
        const raw = flags.get(flag);
        const value = SETTINGS_SCHEMA[field].kind === "integer" && /^\d+$/u.test(raw) ? Number(raw) : raw;
        return [field, value];
    }));
}

const PAGE_FIELDS = SETTINGS_FIELDS.filter((field) => field !== "mode");
const FLAGS_BY_FIELD = Object.fromEntries(Object.entries(SETTING_FLAGS).map(([flag, field]) => [field, flag]));

function readSettings(destination, fileSettings, argvSettings, machine = false) {
    const rules = machine ? { partial: true, fields: PAGE_FIELDS } : { partial: true };
    const file = validateSettings(fileSettings, rules);
    const argv = validateSettings(argvSettings, { partial: true });
    const issues = [
        ...file.issues.map((issue) => presentSettingIssue(issue, `\`${issue.field}\``, true)),
        ...argv.issues.map((issue) => presentSettingIssue(issue, FLAGS_BY_FIELD[issue.field]))
    ];
    const requiredMode = DESTINATIONS[destination.kind]?.mode;
    if (!machine && requiredMode && [fileSettings, argvSettings].some((layer) => layer && Object.hasOwn(layer, "mode"))) {
        issues.push({ code: "destination-mode", stage: "request", field: "mode", params: {}, message: wording("destinationModeInferred") });
    }
    if (issues.length > 0) { throw invalidRequest(issues); }
    return { ...DEFAULT_SETTINGS, ...file.settings, ...argv.settings, ...(requiredMode ? { mode: requiredMode } : {}) };
}

async function machineInvocation(command, signal) {
    const request = await readJson(command.file === "-" ? null : jsonPath(command.file, "request"), "request", signal);
    if (request.schemaVersion !== REQUEST_VERSION) {
        throw requestError("request-version", "schemaVersion", `Use request schema version ${REQUEST_VERSION}.`);
    }
    if (request.contract !== REQUEST_CONTRACT) {
        throw requestError("request-contract", "contract", `Use request contract ${REQUEST_CONTRACT}.`);
    }
    const fields = ["schemaVersion", "contract", "inputs", "destination", "settings", "order", "recursive", "allowPartial"];
    const unknown = Object.keys(request).find((key) => !fields.includes(key));
    if (unknown !== undefined) { throw requestError("request-field", unknown, `Unknown request field ${JSON.stringify(unknown)}.`); }
    const settings = pageSettings(readSettings(requireDestination(request.destination), request.settings === undefined ? {} : request.settings, {}, true));
    return { ...invocation(command.operation, { ...request, settings }), verifiedPathText: true };
}

async function humanInvocation(command, signal) {
    const { flags } = command;
    const file = flags.get("--settings");
    const settings = file === undefined ? {} : await readJson(jsonPath(file, "settings"), "settings", signal);
    const kind = DESTINATION_FLAGS[command.destination];
    const resolved = readSettings({ kind }, settings, flagSettings(flags));
    const timestamp = flags.get("--timestamp");
    if (timestamp !== undefined && (kind !== BESIDE_SOURCES || resolved.mode !== DESTINATIONS[BESIDE_SOURCES].timestampMode)) {
        throw invalidRequest([{ code: "destination-timestamp", stage: "request", field: "destination.timestamp", params: {}, message: wording("destinationTimestampMismatch") }]);
    }
    return invocation(command.operation, {
        inputs: command.inputItems, settings: pageSettings(resolved),
        destination: kind === BESIDE_SOURCES ? besideSources(resolved.mode, timestamp) : { kind, path: flags.get(command.destination) },
        order: flags.get("--order"), recursive: flags.has("--recursive"), allowPartial: flags.has("--allow-partial")
    });
}

function cliInvocation(command, signal) {
    if (command.problem) {
        throw requestError("usage", "arguments", command.machine ? command.problem : `${command.problem} Run ${COMMAND} --help for usage.`);
    }
    return command.machine ? machineInvocation(command, signal) : humanInvocation(command, signal);
}

module.exports = { cliInvocation, usage };
