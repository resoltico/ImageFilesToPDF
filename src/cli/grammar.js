"use strict";

const { SETTINGS_SCHEMA } = require("../core/settings.js");

const { COMMAND } = require("../core/product.js");
const RUN_LINE = `${COMMAND} <convert|plan> <destination> [options] [--] PATH ...`;
const MACHINE_LINE = `${COMMAND} machine <convert|plan> --request FILE|-`;
const OPERATIONS = new Set(["plan", "convert"]);
const SETTING_FLAGS = Object.fromEntries(Object.keys(SETTINGS_SCHEMA)
    .map((key) => [`--${key.replace(/[A-Z]/gu, (letter) => `-${letter.toLowerCase()}`)}`, key]));
const SWITCHES = new Set(["--beside-sources", "--recursive", "--allow-partial"]);
const VALUES = new Set(["--output", "--output-dir", "--order", "--settings", "--timestamp", ...Object.keys(SETTING_FLAGS)]);

function machineArgs(args) {
    const [verb, flag, file, ...extra] = args;
    const operation = OPERATIONS.has(verb) ? verb : "convert";
    if (verb === "schema" && file === undefined && ["request", "result"].includes(flag)) {
        return { kind: "schema", schema: flag, machine: true };
    }
    if (!OPERATIONS.has(verb) || flag !== "--request" || !file || extra.length > 0) {
        return { operation, machine: true, problem: `Use ${MACHINE_LINE} or ${COMMAND} machine schema <request|result>.` };
    }
    return { kind: "run", operation, machine: true, file };
}

function humanArgs(operation, args) {
    const flags = new Map();
    const inputItems = [];
    let operandsOnly = false;
    for (let index = 0; index < args.length; index += 1) {
        const item = args[index];
        if (operandsOnly || !item.startsWith("-")) { inputItems.push(item); }
        else if (item === "--") { operandsOnly = true; }
        else {
            if (flags.has(item)) { return { problem: `The option ${item} can only be used once.` }; }
            if (SWITCHES.has(item)) { flags.set(item, true); }
            else {
                if (!VALUES.has(item)) { return { problem: `Unknown option ${item}. Use -- before dash-prefixed paths.` }; }
                const value = args[index + 1];
                if (!value || value.startsWith("--")) { return { problem: `The option ${item} needs a value.` }; }
                flags.set(item, value);
                index += 1;
            }
        }
    }
    const destinations = ["--output", "--output-dir", "--beside-sources"].filter((flag) => flags.has(flag));
    if (destinations.length !== 1) { return { problem: "Choose one of --output, --output-dir or --beside-sources." }; }
    if (inputItems.length === 0) { return { problem: "Provide at least one input path." }; }
    return { kind: "run", operation, inputItems, flags, destination: destinations[0] };
}

function parseArgs(args) {
    const [verb, ...rest] = args;
    if (args.length === 1 && ["--help", "-h"].includes(verb)) { return { kind: "help" }; }
    if (args.length === 1 && verb === "--version") { return { kind: "version" }; }
    if (verb === "machine") { return machineArgs(rest); }
    if (OPERATIONS.has(verb)) {
        if (rest.length === 1 && ["--help", "-h"].includes(rest[0])) { return { kind: "help" }; }
        return humanArgs(verb, rest);
    }
    return { problem: "Choose convert, plan or machine." };
}

module.exports = { COMMAND, RUN_LINE, MACHINE_LINE, SETTING_FLAGS, parseArgs };
