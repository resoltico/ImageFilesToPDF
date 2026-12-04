"use strict";

const { Buffer } = require("node:buffer");
const { stdout, stderr } = require("node:process");
const { failedRun, RUN_OUTCOME } = require("../core/outcomes.js");
const { errorMessage } = require("../core/errors.js");
const { message, renderDiagnostic, renderingLocale } = require("../core/messages.js");
const { progressText } = require("../core/progress.js");
const { formatDuration } = require("../core/formatting.js");
const { describeOmissions } = require("../core/selection-policy.js");
const { targetLine } = require("../core/plan-diagnostics.js");
const { SETTINGS_SCHEMA } = require("../core/settings.js");
const { exitCode } = require("./exit-code.js");
const { resultText, displayPath: nativePath } = require("./receipt.js");
const { displayPath, visibleText: safe } = require("../core/display-path.js");

function write(stream, text) {
    return new Promise((resolve) => {
        // Stream errors can follow the write callback. Keep the listener for the invocation.
        stream.once("error", () => resolve(false));
        try { stream.write(Buffer.from(text, "utf8"), (error) => resolve(!error)); }
        catch { resolve(false); }
    });
}

function humanPath(path) { return displayPath(nativePath(path)); }

function effectiveSettings(settings, locale) {
    const number = new Intl.NumberFormat(renderingLocale(locale));
    return Object.entries(SETTINGS_SCHEMA).map(([field, { name, unit, description, kind }]) => {
        const displayed = kind === "integer" ? number.format(settings[field]) : settings[field];
        const value = [displayed, unit].filter(Boolean).join(" ");
        const hint = kind === "integer" && description ? ` (${description})` : "";
        return `  ${name} — ${safe(value)}${hint}`;
    });
}

function humanResult(operation, result, locale) {
    const { plan, documents, elapsedMs } = result;
    const omissions = describeOmissions(result, humanPath, locale);
    if (operation === "plan") {
        if (!plan) { return omissions; }
        const ordered = plan.documents.flatMap(({ target, sources }) => [
            targetLine(target, humanPath, locale), ...sources.map((source) => `  ${humanPath(source)}`)
        ]);
        return [message("planIncludes", { count: plan.documents.length }, humanPath, locale), "Effective page settings", ...effectiveSettings(plan.settings, locale),
            ...ordered, omissions].filter(Boolean).join("\n");
    }
    let heading = "noPdfCreated";
    if (documents.some((document) => document.output)) { heading = "reportSaved"; }
    else if (documents.some((document) => document.recovery)) { heading = "reportRecoveries"; }
    return [message(heading, {}, humanPath, locale),
        ...documents.flatMap(({ output, recovery }) => [output && humanPath(output), recovery && `Recovery ${humanPath(recovery)}`].filter(Boolean)),
        omissions, ...(elapsedMs === undefined ? [] : [message("reportElapsed", { time: formatDuration(elapsedMs, locale) }, humanPath, locale)])].filter(Boolean).join("\n");
}

function humanIssues(result, locale) {
    const issues = [...result.issues, ...result.documents.flatMap((document) => document.issues)];
    return [...issues.map((issue) => {
        const text = renderDiagnostic(issue, humanPath, locale);
        const wording = typeof issue.params?.path === "string" ? text : safe(text);
        return issue.source ? `${humanPath(issue.source)} — ${wording}` : wording;
    }),
        ...result.rejected.map((entry) => `${humanPath(entry.path || entry.name)} — ${safe(renderDiagnostic(entry, humanPath, locale))}`),
        ...result.diagnostics.filter(({ stage }) => stage === "workspace").map((entry) =>
            `${safe(renderDiagnostic(entry, humanPath, locale))} ${humanPath(entry.diagnostic.path)}`)].join("\n");
}

function machineReport(operation, result) {
    try { return { text: resultText(operation, result, nativePath), status: exitCode(result) }; }
    catch (error) { return { text: resultText(operation, failedRun(error, result), nativePath), status: 1 }; }
}

async function report({ operation, machine, locale }, result, output = stdout, errors = stderr) {
    if (machine) {
        const { text, status } = machineReport(operation, result);
        if (await write(output, text)) { return status; }
        await write(errors, "Standard output could not be completed.\n");
        return 1;
    }
    const text = result.state === RUN_OUTCOME.invalidRequest ? "" : humanResult(operation, result, locale);
    const diagnostics = humanIssues(result, locale);
    const sent = !text || await write(output, `${text}\n`);
    const reported = !diagnostics || await write(errors, `${diagnostics}\n`);
    return sent && reported ? exitCode(result) : 1;
}

function reportUnexpectedFailure(error) {
    return write(stderr, `${message("commandFailedUnexpectedly", { detail: safe(errorMessage(error)) })}\n`);
}

function terminalProgress(locale) {
    if (!stderr.isTTY) { return undefined; }
    let prior = "";
    let failed = false;
    stderr.on("error", () => { failed = true; });
    return {
        start: () => undefined, pause: () => undefined, close: () => undefined,
        report(event) {
            const { wording, detailText } = progressText(event, humanPath, locale);
            if (failed || wording === prior) { return; }
            prior = wording;
            stderr.write(`${[safe(wording), detailText].filter(Boolean).join(" · ")}\n`);
        }
    };
}

module.exports = { report, reportUnexpectedFailure, write, terminalProgress };
