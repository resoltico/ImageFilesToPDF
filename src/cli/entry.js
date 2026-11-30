"use strict";
const { argv, stdout } = require("node:process");
const { failedRun } = require("../core/outcomes.js");
const { report, write } = require("./transport.js");
const { cliCommand } = require("./request.js");
const { commandSession } = require("../engine/processes.js");
const { convert } = require("../engine/convert.js");

const USER_ARGUMENTS = 2;

async function response(commands) {
    try {
        const command = cliCommand(argv.slice(USER_ARGUMENTS));
        if (command.kind !== "run") { return { text: command.text }; }
        return { outcome: await convert(command.invocation, commands) };
    } catch (error) { return { outcome: failedRun(error) }; }
}

async function main() {
    const commands = commandSession();
    try {
        const { text, outcome } = await response(commands);
        if (outcome) { return await report(outcome); }
        return await write(stdout, text) ? 0 : 1;
    }
    finally { commands.close(); }
}

main().then((code) => { process.exitCode = code; }, () => { process.exitCode = 1; });
