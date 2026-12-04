"use strict";
const { formatDuration } = require("./formatting.js");
const { basename } = require("./paths.js");
const { isWorkspaceName } = require("./workspaces.js");
const { summarizeRun } = require("./run-summary.js");
const { supportedFormatList } = require("./formats.js");
const { describeOmissions } = require("./selection-policy.js");
const { DEFAULT_LOCALE, message, renderDiagnostic } = require("./messages.js");
const { displayPath, visibleText } = require("./display-path.js");

function describeRejections(rejected, heading, renderPath = displayPath, locale = DEFAULT_LOCALE) {
    return `${heading ?? message("reportRefusals", {}, renderPath, locale)}\n${rejected.map((entry) => message("fileIssue", { path: entry.path || entry.name, reason: renderDiagnostic(entry, renderPath, locale) }, renderPath, locale)).join("\n")}`;
}

/*
 * A recovered PDF exists, just not where it was meant to go, so a headline
 * counting only saved PDFs would say nothing was created about a run that
 * made one.
 */
function madeSentence(counts, tell) {
    const saved = counts.saved > 0 ? tell("pdfsCreated", { count: counts.saved }) : "";
    const recovered = counts.recovered > 0
        ? tell("pdfsRecovered", { count: counts.recovered })
        : "";
    return [saved, recovered].filter(Boolean).join(" ") || tell("noPdfCreated");
}

function headline(summary, locale = DEFAULT_LOCALE) {
    const tell = (id, params) => message(id, params, displayPath, locale);
    if (summary.kind === "unconfirmed") { return tell("engineOutcomeUnconfirmed"); }
    const made = madeSentence(summary.counts, tell);
    if (summary.kind === "setup") { return tell("setupFailed"); }
    if (summary.kind === "invalid") { return tell("invalidRequest"); }
    if (summary.kind === "nothing-to-convert") { return tell("nothingToConvert"); }
    if (summary.kind === "stopped") {
        if (summary.counts.saved === 0 && summary.counts.recovered === 0) { return `${tell("stopped")} ${made}`; }
        const unfinished = summary.notStarted + summary.counts.canceled;
        return `${tell("stopped")}${unfinished > 0 ? ` ${tell("pdfsNotCreated", { count: unfinished })}` : ""}\n${made}`;
    }
    return summary.kind === "all-saved" ? made : `${tell("finishedWithIssues")}\n${made}`;
}

// Only the counts that happened, so a run that saved one PDF does not also report zeros.
function countsLine(summary, evidence, tell) {
    const parts = [[summary.counts.saved, "reportCountSaved"], [summary.counts.recovered, "reportCountRecovered"],
        [summary.counts.failed, "reportCountFailed"], [summary.counts.canceled, "reportCountCanceled"],
        [summary.notStarted, "reportCountNotStarted"], [summary.refusals.length, "reportCountRefused"],
        [evidence.duplicates?.length, "reportCountDuplicates"], [evidence.skipped?.length, "reportCountSkips"]]
        .filter(([count]) => count > 0).map(([count, key]) => tell(key, { count }));
    return parts.length > 0 ? `${parts.join("; ")}.` : "";
}

function recoveryReason(cause) {
    const diagnostic = cause?.diagnostic;
    const reason = [diagnostic?.message, ...(Array.isArray(diagnostic) ? diagnostic : []), cause?.message]
        .find((value) => typeof value === "string" && value.trim());
    return reason ? visibleText(reason).replace(/\s+/gu, " ").trim() : message("destinationUnused");
}

function summaryText(summary, { includeHeadline, renderPath, locale }, evidence) {
    const tell = (id, params) => message(id, params, renderPath, locale);
    // An invalid request converted nothing, so it states its problems without counts or a conversion heading.
    if (summary.kind === "invalid" || summary.kind === "setup") {
        return [includeHeadline ? headline(summary, locale) : "", ...summary.problems.map((entry) => renderDiagnostic(entry, renderPath, locale))].filter(Boolean).join("\n\n");
    }
    const saved = summary.saved.map((group) => `${renderPath(group.folder)}\n${group.outputs.map((output) => renderPath(output.name)).join("\n")}`);
    const recovered = summary.recoveries.map((entry) => `${renderPath(entry.location)}\n${recoveryReason(entry.cause)}`);
    return [includeHeadline ? headline(summary, locale) : "", countsLine(summary, evidence, tell), saved.length > 0 ? `${tell("reportSaved")}\n${saved.join("\n\n")}` : "",
        summary.failures.length > 0 ? `${tell("reportFailures")}\n${summary.failures.map((entry) => tell("fileIssue", { path: entry.source, reason: renderDiagnostic(entry, renderPath, locale) })).join("\n")}` : "",
        recovered.length > 0 ? `${tell("reportRecoveries")}\n${recovered.join("\n\n")}` : "",
        summary.problems.length > 0 ? `${tell("reportOtherIssues")}\n${summary.problems.map((entry) => entry.source ? tell("fileIssue", { path: entry.source, reason: renderDiagnostic(entry, renderPath, locale) }) : renderDiagnostic(entry, renderPath, locale)).join("\n")}` : "",
        summary.notStarted > 0 ? tell("reportNotStarted", { count: summary.notStarted }) : "",
        summary.refusals.length > 0 ? describeRejections(summary.refusals, undefined, renderPath, locale) : ""
    ].filter(Boolean).join("\n\n");
}

function workspaceText(diagnostics, renderPath = displayPath, locale = DEFAULT_LOCALE) {
    const workspaces = diagnostics.filter((entry) => entry.stage === "workspace" &&
        ["workspace-retained", "workspace-reclaimed", "workspace-unreadable"].includes(entry.code) &&
        typeof entry.message === "string" && entry.message.trim() &&
        typeof entry.diagnostic?.path === "string" && isWorkspaceName(basename(entry.diagnostic.path)));
    return workspaces.length > 0 ? `${message("reportWorkspaces")}\n${workspaces.map((entry) => `${renderDiagnostic(entry, renderPath, locale)}\n${renderPath(entry.diagnostic.path)}`).join("\n\n")}` : "";
}

// Elapsed time is the last section of the command-line report.
function reportText(result, includeHeadline = true, renderPath = displayPath, locale = DEFAULT_LOCALE) {
    const elapsed = result.elapsedMs === undefined ? "" : formatDuration(result.elapsedMs, locale);
    return [summaryText(summarizeRun(result), { includeHeadline, renderPath, locale }, result), describeOmissions(result, renderPath, locale), workspaceText(result.diagnostics, renderPath, locale), elapsed ? message("reportElapsed", { time: elapsed }, renderPath, locale) : ""].filter(Boolean).join("\n\n");
}

function noImagesHeadline(rejected) {
    return rejected.length > 0 ? message("nothingToConvert") : message("noImagesSelected");
}

function describeNoImages(rejected, includeHeadline = true, locale = DEFAULT_LOCALE) {
    const detail = rejected.length > 0 ? describeRejections(rejected, undefined, displayPath, locale)
        : [message("selectImagesInFinder"), message("supportedFormats", { formats: supportedFormatList() })].join("\n\n");
    return includeHeadline ? `${noImagesHeadline(rejected)}\n\n${detail}` : detail;
}

module.exports = { headline, reportText, noImagesHeadline, describeNoImages, workspaceText };
