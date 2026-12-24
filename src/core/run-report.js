"use strict";
const { formatDuration } = require("./formatting.js");
const { summarizeRun } = require("./run-summary.js");
const { supportedFormatList } = require("./formats.js");
const { describeOmissions } = require("./selection-policy.js");
const { DEFAULT_LOCALE, message, renderDiagnostic, renderingLocale } = require("./messages.js");
const { displayPath, visibleText } = require("./display-path.js");
const { EFFECTIVE_SETTINGS, SETTINGS_SCHEMA, PDF_MODE } = require("./settings.js");
const { modeFor } = require("./conversion-request.js");
const { targetLine, destinationNotes } = require("./plan-diagnostics.js");

function diagnosticText(entry, renderPath, locale) {
    const text = renderDiagnostic(entry, renderPath, locale);
    return entry.messageId ? text : visibleText(text);
}

function describeRejections(rejected, heading, renderPath = displayPath, locale = DEFAULT_LOCALE) {
    return `${heading ?? message("reportRefusals", {}, renderPath, locale)}\n${rejected.map((entry) => message("fileIssue", { path: entry.path || entry.name, reason: diagnosticText(entry, renderPath, locale) }, renderPath, locale)).join("\n")}`;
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

function headline(summary, locale = DEFAULT_LOCALE, renderPath = displayPath) {
    const tell = (id, params) => message(id, params, renderPath, locale);
    if (summary.kind === "unconfirmed") { return tell("engineOutcomeUnconfirmed"); }
    if (summary.destinationRefusal) { return tell("reportDestinationRefused", { reason: diagnosticText(summary.destinationRefusal, renderPath, locale) }); }
    const made = madeSentence(summary.counts, tell);
    if (summary.kind === "setup") { return tell("setupFailed"); }
    if (summary.kind === "invalid") { return tell("invalidRequest"); }
    if (summary.kind === "nothing-to-convert") { return tell("nothingToConvert"); }
    if (summary.kind === "stopped") {
        if (summary.counts.saved === 0 && summary.counts.recovered === 0) { return `${tell("stopped")} ${made}`; }
        return `${tell("stopped")}\n${made}`;
    }
    return summary.kind === "all-saved" ? made : `${tell("finishedWithIssues")}\n${made}`;
}

// Only the counts that happened, so a run that saved one PDF does not also report zeros.
function countsLine(summary, evidence, tell) {
    const countConfirmed = summary.kind === "unconfirmed";
    const parts = [[countConfirmed ? summary.counts.saved : 0, "reportCountSaved"],
        [countConfirmed ? summary.counts.recovered : 0, "reportCountRecovered"],
        [summary.counts.failed, "reportCountFailed"], [summary.counts.canceled + summary.notStarted, "reportCountNotCreated"],
        [summary.refusals.length, evidence.reviewed ? "reportCountExcluded" : "reportCountRefused"],
        [evidence.duplicates?.length, "reportCountDuplicates"]]
        .filter(([count]) => count > 0).map(([count, key]) => tell(key, { count }));
    return parts.length > 0 ? `${parts.join("; ")}.` : "";
}

function recoveryReason(cause, renderPath, locale) {
    return cause?.message ? diagnosticText(cause, renderPath, locale) : message("destinationUnused");
}

const resultSection = (text) => ({ channel: "result", text });
const diagnosticSection = (text) => ({ channel: "diagnostic", text });

function describeProblems(problems, { renderPath, locale, tell }) {
    return problems.map((entry) => {
        const reason = diagnosticText(entry, renderPath, locale);
        return entry.source ? tell("fileIssue", { path: entry.source, reason }) : reason;
    }).join("\n");
}

function embeddedMetadata(result, tell) {
    return result.documents.filter(({ embeddedSourceMetadata: count }) => count > 0)
        .map(({ embeddedSourceMetadata: count, output, recovery }) =>
            tell("embeddedMetadataNotice", { count, path: output ?? recovery })).join("\n");
}

function conversionReport(summary, result, view) {
    const { includeHeadline, renderPath, locale, tell, fullPaths } = view;
    const heading = includeHeadline ? headline(summary, locale, renderPath) : "";
    if (summary.kind === "setup" || summary.kind === "invalid" && !summary.destinationRefusal) {
        return [diagnosticSection(heading), diagnosticSection(describeProblems(summary.problems, view))];
    }
    const separate = result.settings?.mode === PDF_MODE.separate;
    const pair = (source, output) => tell("reportSourceToPdf", { source: renderPath(source), output: renderPath(output) });
    const outputLine = ({ path, name, sources }) => {
        const output = fullPaths ? path : name;
        return separate ? pair(sources[0], output) : renderPath(output);
    };
    const saved = summary.saved.map(({ folder, outputs }) =>
        [...(fullPaths ? [] : [renderPath(folder)]), ...outputs.map(outputLine)].join("\n"));
    const recovered = summary.recoveries.map(({ location, sources, cause }) =>
        [separate ? pair(sources[0], location) : renderPath(location), recoveryReason(cause, renderPath, locale)].join("\n"));
    return [resultSection(heading), resultSection(countsLine(summary, result, tell)),
        resultSection(saved.length > 0 ? `${tell("reportSaved")}\n${saved.join("\n\n")}` : ""),
        diagnosticSection(summary.failures.length > 0 ? `${tell("reportFailures")}\n${describeProblems(summary.failures, view)}` : ""),
        resultSection(recovered.length > 0 ? `${tell("reportRecoveries")}\n${recovered.join("\n\n")}` : ""),
        resultSection(embeddedMetadata(result, tell)),
        diagnosticSection(summary.problems.length > 0 ? `${tell("reportOtherIssues")}\n${describeProblems(summary.problems, view)}` : ""),
        diagnosticSection(summary.refusals.length > 0 ? describeRejections(summary.refusals, undefined, renderPath, locale) : "")];
}

function describePlan(plan, { tell, renderPath, locale }) {
    if (!plan?.documents.length) { return ""; }
    const number = new Intl.NumberFormat(renderingLocale(locale));
    const settings = Object.entries(SETTINGS_SCHEMA).filter(([field]) => Object.hasOwn(plan.settings, field)).map(([field, { name, unit, description, kind }]) => {
        const displayed = kind === "integer" ? number.format(plan.settings[field]) : plan.settings[field];
        const value = [displayed, unit].filter(Boolean).join(unit === "%" ? "" : " ");
        const hint = description ? ` (${description})` : "";
        return `  ${name} — ${visibleText(value)}${hint}`;
    });
    return [tell("planIncludes", { count: plan.documents.length }), tell("effectivePageSettings"), ...settings,
        ...(plan.rasterBudgetLimitedPages ? [tell("rasterBudgetNotice", { count: plan.rasterBudgetLimitedPages })] : []),
        tell("planDestination"), `  ${EFFECTIVE_SETTINGS.mode.name} — ${modeFor(plan.destination)}`,
        ...plan.documents.flatMap(({ target, sources }) => [targetLine(target, renderPath, locale), ...sources.map((source) => `  ${renderPath(source)}`)]),
        ...destinationNotes(plan.documents, renderPath, locale)
    ].join("\n");
}

function planReport(result, view) {
    const { renderPath, locale } = view;
    return [resultSection(describePlan(result.plan, view)),
        diagnosticSection(result.issues.map((issue) => diagnosticText(issue, renderPath, locale)).join("\n")),
        diagnosticSection(result.rejected.length ? describeRejections(result.rejected, undefined, renderPath, locale) : "")];
}

function reportSections(result, viewOptions = {}) {
    const { operation, includeHeadline = true, requestHeadline = true, fullPaths = false, renderPath = displayPath, locale = DEFAULT_LOCALE } = viewOptions;
    const tell = (id, params) => message(id, params, renderPath, locale);
    const summary = operation === "plan" ? null : summarizeRun(result);
    const requestOnly = !requestHeadline && summary?.kind === "invalid" && !summary.destinationRefusal;
    const view = { includeHeadline: includeHeadline && !requestOnly, renderPath, locale, tell, fullPaths };
    const sections = summary ? conversionReport(summary, result, view) : planReport(result, view);
    if (requestOnly) { return sections.filter(({ text }) => text); }
    const recovered = result.diagnostics?.flatMap(({ kind, path, possibleCopy }) => {
        if (kind === "workspace-journal-unreadable") { return [tell("workspaceJournalUnreadable", { path })]; }
        if (kind === "unreadable-journal-recovered") { return [tell("unreadableJournalRecovered", { path })]; }
        if (kind === "unreadable-journal-cleared") { return [tell("unreadableJournalCleared", { path })]; }
        if (kind === "unreadable-journal-deferred") { return [tell("unreadableJournalDeferred", { path })]; }
        if (kind === "interrupted-validation-deferred") { return [tell("interruptedValidationDeferred", { path })]; }
        if (kind === "interrupted-validation-pending") { return [tell("interruptedValidationPending", { path })]; }
        if (kind === "interrupted-downloads-unavailable") { return [tell("interruptedDownloadsUnavailable", { path })]; }
        if (kind === "interrupted-private-copy-retained") { return [tell("interruptedPrivateCopyRetained", { path })]; }
        if (kind === "interrupted-staging-retained") { return [tell("interruptedStagingRetained", { path })]; }
        if (kind === "interrupted-save") { return [tell("interruptedSave", { path })]; }
        if (kind === "interrupted-entry-left") { return [tell("publicationEntryLeft", { path })]; }
        if (kind !== "interrupted-recovery") { return []; }
        return [[tell("interruptedRecovery", { path }), possibleCopy ? tell("interruptedPossibleCopy", { path: possibleCopy }) : ""].filter(Boolean).join("\n")];
    }) ?? [];
    const elapsed = result.elapsedMs === undefined ? "" : tell("reportElapsed", { time: formatDuration(result.elapsedMs, locale) });
    return [...sections, ...recovered.map(resultSection), resultSection(describeOmissions(result, renderPath, locale)), resultSection(elapsed)].filter(({ text }) => text);
}

function reportText(result, includeHeadline = true, renderPath = displayPath, locale = DEFAULT_LOCALE) {
    return reportSections(result, { includeHeadline, renderPath, locale }).map(({ text }) => text).join("\n\n");
}

function noImagesHeadline(rejected) {
    return rejected.length > 0 ? message("nothingToConvert") : message("noImagesSelected");
}

function describeNoImages(rejected, includeHeadline = true, locale = DEFAULT_LOCALE) {
    const detail = rejected.length > 0 ? describeRejections(rejected, undefined, displayPath, locale)
        : [message("selectImagesInFinder"), message("supportedFormats", { formats: supportedFormatList() })].join("\n\n");
    return includeHeadline ? `${noImagesHeadline(rejected)}\n\n${detail}` : detail;
}

module.exports = { headline, reportSections, reportText, noImagesHeadline, describeNoImages };
