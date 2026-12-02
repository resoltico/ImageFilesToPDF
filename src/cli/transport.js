"use strict";

const { Buffer } = require("node:buffer");
const { stdout, stderr } = require("node:process");
const { failedRun } = require("../core/outcomes.js");
const { errorMessage } = require("../core/errors.js");
const { message } = require("../core/messages.js");
const { progressText } = require("../core/progress.js");
const { formatDuration, plural } = require("../core/formatting.js");
const { describeOmissions } = require("../core/selection-policy.js");
const { SETTINGS_SCHEMA } = require("../core/settings.js");
const { exitCode } = require("./exit-code.js");
const { resultText, displayPath } = require("./receipt.js");

function write(stream, text) {
    return new Promise((resolve) => {
        // Stream errors can follow the write callback. Keep the listener for the invocation.
        stream.once("error", () => resolve(false));
        try { stream.write(Buffer.from(text, "utf8"), (error) => resolve(!error)); }
        catch { resolve(false); }
    });
}

const HEXADECIMAL = 16;

function safe(text) {
    return String(text).replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, (character) => `\\u{${character.codePointAt(0).toString(HEXADECIMAL)}}`);
}

function humanPath(path) { return safe(displayPath(path)); }

function effectiveSettings(settings) {
    return Object.entries(SETTINGS_SCHEMA).map(([field, { name, unit, description, kind }]) => {
        const value = [settings[field], unit].filter(Boolean).join(" ");
        const hint = kind === "integer" && description ? ` (${description})` : "";
        return `  ${name} — ${safe(value)}${hint}`;
    });
}

function humanResult(operation, result) {
    const { plan, documents, elapsedMs } = result;
    const omissions = describeOmissions(result, humanPath);
    if (operation === "plan") {
        if (!plan) { return omissions; }
        const ordered = plan.documents.flatMap(({ intended, sources }) => [
            `Planned PDF ${humanPath(intended)}`, ...sources.map((source) => `  ${humanPath(source)}`)
        ]);
        return [`Plan includes ${plural(plan.documents.length, "PDF")}.`, "Effective page settings", ...effectiveSettings(plan.settings),
            ...(plan.provisionalNames ? ["Separate filenames are provisional until conversion checks the destination filesystem."] : []),
            ...ordered, omissions].filter(Boolean).join("\n");
    }
    let heading = "noPdfCreated";
    if (documents.some((document) => document.output)) { heading = "reportSaved"; }
    else if (documents.some((document) => document.recovery)) { heading = "reportRecoveries"; }
    return [message(heading),
        ...documents.flatMap(({ output, recovery }) => [output && humanPath(output), recovery && `Recovery ${humanPath(recovery)}`].filter(Boolean)),
        omissions, ...(elapsedMs === undefined ? [] : [message("reportElapsed", { time: formatDuration(elapsedMs) })])].filter(Boolean).join("\n");
}

function humanIssues(result) {
    const issues = [...result.issues, ...result.documents.flatMap((document) => document.issues)];
    return [...issues.map((issue) => issue.source ? `${humanPath(issue.source)} — ${safe(issue.message)}` : safe(issue.message)),
        ...result.rejected.map(({ path, name, reason }) => `${humanPath(path || name)} — ${safe(reason)}`),
        ...result.diagnostics.filter(({ stage }) => stage === "workspace").map(({ message: wording, diagnostic }) =>
            `${safe(wording)} ${humanPath(diagnostic.path)}`)].join("\n");
}

function machineReport(operation, result) {
    try { return { text: resultText(operation, result), status: exitCode(result) }; }
    catch (error) { return { text: resultText(operation, failedRun(error, result)), status: 1 }; }
}

async function report({ operation, machine }, result, output = stdout, errors = stderr) {
    if (machine) {
        const { text, status } = machineReport(operation, result);
        if (await write(output, text)) { return status; }
        await write(errors, "Standard output could not be completed.\n");
        return 1;
    }
    const text = humanResult(operation, result);
    const diagnostics = humanIssues(result);
    const sent = !text || await write(output, `${text}\n`);
    const reported = !diagnostics || await write(errors, `${diagnostics}\n`);
    return sent && reported ? exitCode(result) : 1;
}

function reportUnexpectedFailure(error) {
    return write(stderr, `${message("commandFailedUnexpectedly", { detail: safe(errorMessage(error)) })}\n`);
}

function terminalProgress(stream = stderr) {
    if (!stream.isTTY) { return undefined; }
    let prior = "";
    let failed = false;
    stream.on("error", () => { failed = true; });
    return {
        start: () => undefined, pause: () => undefined, close: () => undefined,
        report(event) {
            const { wording, detailText } = progressText(event);
            if (failed || wording === prior) { return; }
            prior = wording;
            stream.write(`${[wording, detailText].filter(Boolean).map(safe).join(" · ")}\n`);
        }
    };
}

module.exports = { report, reportUnexpectedFailure, write, terminalProgress };
