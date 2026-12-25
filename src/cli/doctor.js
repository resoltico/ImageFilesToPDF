"use strict";

const fs = require("node:fs/promises");
const { stdout, versions } = require("node:process");
const { checkTools, probeCicp } = require("../engine/tools.js");
const { commandSession } = require("../engine/processes.js");
const { localPath } = require("../engine/paths.js");
const { visibleText } = require("../core/display-path.js");
const { message } = require("../core/messages.js");
const { write } = require("./transport.js");
const { validateSettingsFile } = require("./request.js");
const { DOCTOR_VERSION } = require("./schemas.js");
const INVALID_ARGUMENTS = 2;

function check(id, status, remedy, facts = {}) {
    return { id, status, remedy: status === "passed" ? "" : message(remedy), ...facts };
}

async function observeInput(checks, { id, operand, remedy, showPaths }, run) {
    if (operand === undefined) { return; }
    const facts = showPaths ? { path: operand } : {};
    try {
        await run(operand);
        checks.push(check(id, "passed", remedy, facts));
    } catch { checks.push(check(id, "failed", remedy, facts)); }
}

async function inspectInstall(command, scope, checks) {
    const { flags } = command;
    const showPaths = flags.has("--show-paths");
    const commands = commandSession();
    let tools = null;
    const observations = new Map();
    let scratchRetained = false;
    try {
        await observeInput(checks, { id: "settings", operand: flags.get("--settings"), remedy: "doctorSettingsRemedy", showPaths },
            (file) => validateSettingsFile(file, commands.signal));
        await observeInput(checks, { id: "destination", operand: flags.get("--destination"), remedy: "doctorDestinationRemedy", showPaths }, async (directory) => {
            const observed = localPath(directory);
            if (!(await fs.stat(observed)).isDirectory()) { throw new Error("Not a directory."); }
            await fs.access(observed, fs.constants.R_OK);
        });
        try {
            tools = await checkTools(commands, undefined, scope, ({ name, status, origin, version }, path, retained) => {
                if (retained === true) { scratchRetained = true; }
                observations.set(name, check(name, status, "doctorToolRemedy",
                    { origin, version, ...(showPaths && path ? { path } : {}) }));
            });
            checks.push(check("probe-scratch", "passed", "doctorScratchRemedy"));
        } catch (error) {
            const scratch = error.issues?.some(({ code }) => code === "setup-directory");
            if (error.issues?.some(({ code }) => code === "windows-platform")) {
                checks.push(check("windows-platform", "failed", "doctorWindowsPlatformRemedy"));
            }
            checks.push(check("probe-scratch", scratch ? "failed" : "unconfirmed",
                scratchRetained ? "doctorScratchRetainedRemedy" : "doctorScratchRemedy", { scratchRetained }));
        }
        function reportTool(name) {
            checks.push(observations.get(name) ?? check(name, "unconfirmed", "doctorToolRemedy"));
        }
        if (scope !== "inspection") { reportTool("vips"); }
        reportTool("vipsheader");
        if (flags.has("--cicp")) {
            const result = tools ? await probeCicp(commands, tools) : { status: "unconfirmed", scratchRetained: false };
            checks.push(check("cicp", result.status, result.scratchRetained ? "doctorScratchRetainedRemedy" : "doctorCicpRemedy",
                { scratchRetained: result.scratchRetained }));
        }
    } finally { await commands.close(); }
}

async function doctor(command) {
    const scope = command.flags.has("--plan") ? "inspection" : "conversion";
    const checks = [check("node", "passed", "doctorRuntimeRemedy", { version: versions.node })];
    if (command.problem) { checks.push(check("arguments", "failed", "doctorSyntaxRemedy", { cause: command.problem })); }
    else {
        try { await inspectInstall(command, scope, checks); }
        catch { checks.push(check("runtime", "unconfirmed", "doctorRuntimeRemedy")); }
    }
    const healthy = checks.every(({ status }) => status === "passed");
    const report = { schemaVersion: DOCTOR_VERSION, scope, healthy, checks };
    const text = command.machine ? JSON.stringify(report) : checks.map((entry) => {
        const line = message("doctorCheck", entry).trim();
        return [line, entry.version, entry.path && visibleText(entry.path)].filter(Boolean).join(" ");
    }).join("\n");
    if (!await write(stdout, `${text}\n`)) { return 1; }
    return command.problem ? INVALID_ARGUMENTS : Number(!healthy);
}

module.exports = { doctor };
