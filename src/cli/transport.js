"use strict";

const { Buffer } = require("node:buffer");
const { stdout, stderr, env } = require("node:process");
const { failedRun, RUN_OUTCOME } = require("../core/outcomes.js");
const { errorMessage } = require("../core/errors.js");
const { message } = require("../core/messages.js");
const { progressText } = require("../core/progress.js");
const { reportSections } = require("../core/run-report.js");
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

function machineReport(operation, result) {
    try { return { text: resultText(operation, result, nativePath), status: exitCode(result) }; }
    catch (error) { return { text: resultText(operation, failedRun(error, result), nativePath), status: 1 }; }
}

async function report({ operation, machine, locale }, result, output = stdout, errors = stderr) {
    if (machine) {
        const { text, status } = machineReport(operation, result);
        if (await write(output, text)) { return status; }
        await write(errors, `${message("stdoutIncomplete")}\n`);
        return 1;
    }
    const invalid = result.state === RUN_OUTCOME.invalidRequest;
    const sections = reportSections(result, { operation, includeHeadline: !invalid, fullPaths: true, renderPath: humanPath, locale });
    const text = invalid ? "" : sections.filter(({ channel }) => channel === "result").map(({ text: section }) => section).join("\n");
    const diagnostics = sections.filter(({ channel }) => channel === "diagnostic").map(({ text: section }) => section).join("\n");
    const sent = !text || await write(output, `${text}\n`);
    const reported = !diagnostics || await write(errors, `${diagnostics}\n`);
    return sent && reported ? exitCode(result) : 1;
}

function reportUnexpectedFailure(error) {
    return write(stderr, `${message("commandFailedUnexpectedly", { detail: safe(errorMessage(error)) })}\n`);
}

function terminalProgress(locale) {
    if (!stderr.isTTY) { return undefined; }
    const updating = env.TERM !== "dumb";
    let prior = "";
    let open = false;
    let failed = false;
    stderr.on("error", () => { failed = true; open = false; });
    const finishLine = () => {
        if (open) { stderr.write("\n"); }
        open = false;
        prior = "";
    };
    return {
        start: () => undefined, pause: finishLine, close: finishLine,
        report(event) {
            const { wording, detailText } = progressText(event, humanPath, locale);
            const line = [safe(wording), detailText].filter(Boolean).join(" · ");
            const key = updating ? line : event.phase;
            if (failed || key === prior) { return; }
            prior = key;
            if (updating) {
                stderr.write(`\r\x1b[2K${line}`);
                open = true;
            } else { stderr.write(`${line}\n`); }
        }
    };
}

module.exports = { report, reportUnexpectedFailure, write, terminalProgress };
