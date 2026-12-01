"use strict";

const { argv, stdout } = require("node:process");
const { APP_NAME, VERSION } = require("../core/product.js");
const { failedRun } = require("../core/outcomes.js");
const { report, reportUnexpectedFailure, write, terminalProgress } = require("./transport.js");
const { parseArgs } = require("./grammar.js");
const { cliInvocation, usage } = require("./request.js");
const { schemaText } = require("./schemas.js");
const { commandSession } = require("../engine/processes.js");
const { convert } = require("../engine/convert.js");

const USER_ARGUMENTS = 2;

async function result(command, commands) {
    try {
        const request = await cliInvocation(command, commands.signal);
        return await convert(request, commands, { sink: command.machine ? undefined : terminalProgress() });
    } catch (error) { return failedRun(error); }
}

function openCommands() {
    try { return { commands: commandSession() }; }
    catch (error) { return { failure: failedRun(error) }; }
}

async function main() {
    const command = parseArgs(argv.slice(USER_ARGUMENTS));
    const text = { help: usage, version: () => `${APP_NAME} ${VERSION}\n`, schema: () => schemaText(command.schema) };
    if (Object.hasOwn(text, command.kind)) { return await write(stdout, text[command.kind]()) ? 0 : 1; }
    const contract = { operation: command.operation ?? "convert", machine: command.machine };
    const { commands, failure } = openCommands();
    if (failure) { return report(contract, failure); }
    try { return await report(contract, await result(command, commands)); }
    finally { commands.close(); }
}

main().then((code) => { process.exitCode = code; }, (error) => {
    process.exitCode = 1;
    return reportUnexpectedFailure(error);
});
