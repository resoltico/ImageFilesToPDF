"use strict";

const { APP_NAME, VERSION } = require("../core/product.js");
const { DEFAULT_SETTINGS, SETTINGS_SCHEMA } = require("../core/settings.js");
const { message: wording } = require("../core/messages.js");
const { TIMESTAMP_FORM } = require("../core/timestamps.js");
const { AUTOMATIC_DESTINATION, resolveSettings, requireTimestamp, invalidRequest } = require("../core/conversion-request.js");
const { PathRefusal } = require("../core/path-refusal.js");
const { localPath } = require("../engine/paths.js");
const { readJson } = require("./json-input.js");
const { COMMAND, RUN_LINE, MACHINE_LINE, SETTING_FLAGS } = require("./grammar.js");
const { REQUEST_VERSION } = require("./schemas.js");

function settingsHelp(locale) {
    return Object.entries(SETTING_FLAGS).map(([flag, field]) => {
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
  --mode                    Choose a PDF mode only with --beside-sources (also accepted in settings)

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

function hasOnly(record, allowed) {
    return record && typeof record === "object" && !Array.isArray(record) && Object.keys(record).every((key) => allowed.includes(key));
}

const KIND_BY_FLAG = { "--output": "file", "--output-dir": "directory" };

function checkInput(value) { return typeof value === "string" && value !== ""; }

function destinationOf(value) {
    if (hasOnly(value, ["kind"]) && value.kind === "beside-sources") { return AUTOMATIC_DESTINATION; }
    if (hasOnly(value, ["kind", "path"]) && ["file", "directory"].includes(value.kind) && checkInput(value.path)) { return value; }
    throw requestError("request-destination", "destination", "Provide a file or directory destination with a path, or choose beside-sources.");
}

function invocation(operation, { inputs, settings = {}, order = "natural", recursive = false, allowPartial = false, timestamp, destination }, flags = {}) {
    if (!Array.isArray(inputs) || inputs.length === 0 || !inputs.every(checkInput)) {
        throw requestError("request-inputs", "inputs", "Provide at least one nonempty input path.");
    }
    if (!["given", "natural"].includes(order)) { throw requestError("request-order", "order", "Choose given or natural order."); }
    if (typeof recursive !== "boolean" || typeof allowPartial !== "boolean") {
        throw requestError("request-type", typeof recursive === "boolean" ? "allowPartial" : "recursive", "Use a JSON boolean.");
    }
    const target = destinationOf(destination);
    return { operation, inputItems: inputs, order, recursive, allowPartial, settings: resolveSettings(target, settings, flags),
        timestamp: timestamp === undefined ? undefined : requireTimestamp(timestamp), destination: target };
}

async function machineInvocation(command, signal) {
    const request = await readJson(command.file === "-" ? null : jsonPath(command.file, "request"), "request", signal);
    if (request.schemaVersion !== REQUEST_VERSION) {
        throw requestError("request-version", "schemaVersion", `Use request schema version ${REQUEST_VERSION}.`);
    }
    const fields = ["schemaVersion", "inputs", "destination", "settings", "order", "recursive", "allowPartial", "timestamp"];
    const unknown = Object.keys(request).find((key) => !fields.includes(key));
    if (unknown !== undefined) { throw requestError("request-field", unknown, `Unknown request field ${JSON.stringify(unknown)}.`); }
    return { ...invocation(command.operation, request), verifiedPathText: true };
}

function flagSettings(flags) {
    return Object.fromEntries(Object.entries(SETTING_FLAGS).filter(([flag]) => flags.has(flag)).map(([flag, field]) => {
        const raw = flags.get(flag);
        const value = SETTINGS_SCHEMA[field].kind === "integer" && /^\d+$/u.test(raw) ? Number(raw) : raw;
        return [field, value];
    }));
}

async function humanInvocation(command, signal) {
    const { flags } = command;
    const file = flags.get("--settings");
    const settings = file === undefined ? {} : await readJson(jsonPath(file, "settings"), "settings", signal);
    const kind = KIND_BY_FLAG[command.destination];
    return invocation(command.operation, {
        inputs: command.inputItems, settings,
        destination: kind ? { kind, path: flags.get(command.destination) } : AUTOMATIC_DESTINATION,
        order: flags.get("--order"), recursive: flags.has("--recursive"), allowPartial: flags.has("--allow-partial"),
        timestamp: flags.get("--timestamp")
    }, flagSettings(flags));
}

function cliInvocation(command, signal) {
    if (command.problem) {
        throw requestError("usage", "arguments", command.machine ? command.problem : `${command.problem} Run ${COMMAND} --help for usage.`);
    }
    return command.machine ? machineInvocation(command, signal) : humanInvocation(command, signal);
}

module.exports = { cliInvocation, usage };
