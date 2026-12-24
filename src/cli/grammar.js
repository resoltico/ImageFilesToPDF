"use strict";

const { DESTINATIONS } = require("../core/conversion-request.js");
const { SETTINGS_SCHEMA } = require("../core/settings.js");
const { message } = require("../core/messages.js");
const { visibleText } = require("../core/display-path.js");

const { COMMAND } = require("../core/product.js");
const RUN_LINE = `${COMMAND} <convert|plan> <destination> [options] [--] PATH ...`;
const MACHINE_LINE = `${COMMAND} machine <convert|plan> --request FILE|-`;
const OPERATIONS = new Set(["plan", "convert"]);
const HELP = new Set(["--help", "-h", "help"]);
const SETTING_FLAGS = Object.fromEntries(Object.keys(SETTINGS_SCHEMA)
    .map((key) => [`--${key.replace(/Micrometres$/u, "Mm").replace(/[A-Z]/gu, (letter) => `-${letter.toLowerCase()}`)}`, key]));
const DESTINATION_FLAGS = Object.fromEntries(Object.entries(DESTINATIONS).map(([kind, { flag }]) => [flag, kind]));
const SWITCHES = new Set(["--beside-sources", "--recursive", "--allow-partial"]);
const VALUES = new Set(["--output", "--output-dir", "--order", "--settings", "--timestamp", "--mode", ...Object.keys(SETTING_FLAGS)]);
const DOCTOR_SWITCHES = new Set(["--json", "--plan", "--show-paths", "--cicp"]);
const DOCTOR_VALUES = new Set(["--settings", "--destination"]);

function doctorArgs(args) {
    const doctor = { kind: "doctor", flags: new Map(), machine: args.includes("--json") };
    for (let index = 0; index < args.length; index += 1) {
        const flag = args[index];
        if (doctor.flags.has(flag)) { return { ...doctor, problem: "duplicate-option" }; }
        if (DOCTOR_SWITCHES.has(flag)) { doctor.flags.set(flag, true); }
        else if (DOCTOR_VALUES.has(flag) && args[index + 1] && !args[index + 1].startsWith("--")) {
            doctor.flags.set(flag, args[index + 1]);
            index += 1;
        } else { return { ...doctor, problem: "invalid-option" }; }
    }
    return doctor.flags.has("--plan") && doctor.flags.has("--cicp") ? { ...doctor, problem: "cicp-requires-conversion" } : doctor;
}

function machineArgs(args) {
    if (args.length === 1 && HELP.has(args[0])) { return { kind: "help" }; }
    const [verb, flag, file, ...extra] = args;
    const operation = OPERATIONS.has(verb) ? verb : null;
    if (verb === "schema" && file === undefined && ["request", "result", "settings", "doctor"].includes(flag)) {
        return { kind: "schema", schema: flag, machine: true };
    }
    if (!OPERATIONS.has(verb) || flag !== "--request" || !file || extra.length > 0) {
        return { operation, machine: true, problem: message("cliMachineSyntax", { machineLine: MACHINE_LINE, command: COMMAND }) };
    }
    return { kind: "run", operation, machine: true, file };
}

function unknownOption(item) {
    const [option] = item.split("=", 1);
    return VALUES.has(option)
        ? message("cliInlineOption", { option })
        : message("cliUnknownOption", { option: visibleText(item) });
}

function humanArgs(args) {
    const flags = new Map();
    const inputItems = [];
    let operandsOnly = false;
    for (let index = 0; index < args.length; index += 1) {
        const item = args[index];
        if (operandsOnly || !item.startsWith("-")) { inputItems.push(item); }
        else if (item === "--") { operandsOnly = true; }
        else {
            if (flags.has(item)) { return { problem: message("cliRepeatedOption", { option: item }) }; }
            if (SWITCHES.has(item)) { flags.set(item, true); }
            else {
                if (!VALUES.has(item)) { return { problem: unknownOption(item) }; }
                const value = args[index + 1];
                if (!value || value.startsWith("--")) { return { problem: message("cliOptionNeedsValue", { option: item }) }; }
                flags.set(item, value);
                index += 1;
            }
        }
    }
    const destinations = Object.keys(DESTINATION_FLAGS).filter((flag) => flags.has(flag));
    if (destinations.length !== 1) { return { problem: message("cliChooseDestination") }; }
    if (inputItems.length === 0) { return { problem: message("cliInputRequired") }; }
    return { kind: "run", inputItems, flags, destination: destinations[0] };
}

function parseArgs(args) {
    const [verb, ...rest] = args;
    if (args.length === 1 && HELP.has(verb)) { return { kind: "help" }; }
    if (verb === "--version") {
        return rest.length === 0 ? { kind: "version" } : { problem: message("cliStandaloneOption", { option: verb }) };
    }
    if (verb === "machine") { return machineArgs(rest); }
    if (verb === "doctor") { return doctorArgs(rest); }
    if (OPERATIONS.has(verb)) {
        if (rest.length === 1 && ["--help", "-h"].includes(rest[0])) { return { kind: "help" }; }
        return { operation: verb, ...humanArgs(rest) };
    }
    return { problem: message("cliChooseCommand") };
}

module.exports = { COMMAND, RUN_LINE, MACHINE_LINE, SETTING_FLAGS, DESTINATION_FLAGS, parseArgs };
