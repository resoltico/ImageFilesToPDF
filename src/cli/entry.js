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
const { windowsOperands } = require("./windows-operands.js");
const { doctor } = require("./doctor.js");

const USER_ARGUMENTS = 2;

async function result(command, commands, locale) {
    try {
        const request = await cliInvocation(command, commands?.signal);
        const expandInputItems = !command.machine && commands.windows
            ? (items) => windowsOperands(items, commands.windows) : undefined;
        return await convert(request, commands, { expandInputItems, sink: command.machine ? undefined : terminalProgress(locale) });
    } catch (error) { return failedRun(error); }
}

function openCommands() {
    try { return { commands: commandSession() }; }
    catch (error) { return { failure: failedRun(error) }; }
}

async function main() {
    const command = parseArgs(argv.slice(USER_ARGUMENTS));
    if (command.kind === "doctor") { return await doctor(command); }
    const { locale } = new Intl.NumberFormat().resolvedOptions();
    const text = { help: () => usage(locale), version: () => `${APP_NAME} ${VERSION}\n`, schema: () => schemaText(command.schema) };
    if (Object.hasOwn(text, command.kind)) { return await write(stdout, text[command.kind]()) ? 0 : 1; }
    const contract = { locale, operation: command.operation ?? null, machine: command.machine };
    const { commands, failure } = command.problem ? {} : openCommands();
    let outcome = failure ?? await result(command, commands, locale);
    let teardownFailed = false;
    try { await commands?.close(); }
    catch (error) {
        teardownFailed = true;
        outcome = failedRun(error, outcome);
    }
    const status = await report(contract, outcome);
    return teardownFailed ? 1 : status;
}

main().then((code) => { process.exitCode = code; }, (error) => {
    process.exitCode = 1;
    return reportUnexpectedFailure(error);
});
