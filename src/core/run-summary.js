"use strict";
const { RUN_OUTCOME, ISSUE } = require("./outcomes.js");
const { dirname, basename } = require("./paths.js");

const FIXED_SUMMARIES = new Map([
    [RUN_OUTCOME.complete, null],
    [RUN_OUTCOME.incomplete, null],
    [RUN_OUTCOME.canceled, "stopped"],
    [RUN_OUTCOME.invalidRequest, "invalid"],
    [RUN_OUTCOME.setupFailed, "setup"]
]);

const DESTINATION_REFUSALS = new Set([ISSUE.outputExists, "destination-changed", "destination-unreadable",
    "destination-read-only", "destination-denied", "destination-unavailable", "destination-missing", "destination-not-folder", "destination-in-use"]);

function summaryKind(outcome, counts) {
    if (outcome.issues.some(({ code }) => code === ISSUE.unconfirmedOutcome)) { return "unconfirmed"; }
    const kind = FIXED_SUMMARIES.get(outcome.state);
    if (kind === undefined) { throw new Error(`Unknown run outcome: ${outcome.state}`); }
    if (kind) { return kind; }
    if (outcome.documents.length === 0 && outcome.issues.every((issue) => issue.code === "no-images")) { return "nothing-to-convert"; }
    // A run with no documents and no issues was settled above as nothing to convert.
    if (counts.saved === outcome.documents.length && outcome.issues.length === 0 &&
        (outcome.rejected.length === 0 || outcome.reviewed === true) &&
        outcome.documents.every((document) => document.issues.length === 0)) { return "all-saved"; }
    return counts.saved > 0 ? "some-saved" : "none-saved";
}

function recoveryCause(issues) {
    return issues.find((issue) => issue.stage === "publication" && issue.code !== "canceled")
        ?? issues.find((issue) => issue.stage === "publication") ?? issues[0];
}

function summaryProblem(issue, source) {
    const { message, messageId, params, messageParams } = issue;
    return { source, message, ...(messageId === undefined ? {} : { messageId, params }), ...(messageParams === undefined ? {} : { messageParams }) };
}

/** Presentation-independent facts; machine run state and GUI consent semantics remain distinct. */
function summarizeRun(outcome) {
    const counts = { saved: 0, recovered: 0, failed: 0, canceled: 0, "not-started": 0 };
    const folders = new Map();
    const failures = [];
    const recoveries = [];
    const problems = [];
    for (const document of outcome.documents) {
        counts[document.state] += 1;
        if (document.state === "saved") {
            const folder = dirname(document.output);
            if (!folders.has(folder)) { folders.set(folder, []); }
            folders.get(folder).push({ path: document.output, name: basename(document.output), sources: document.sources });
        }
        const cause = document.state === "recovered" ? recoveryCause(document.issues) : null;
        if (document.state === "recovered") { recoveries.push({ location: document.recovery, sources: document.sources, ...(cause ? { cause } : {}) }); }
        const into = document.state === "failed" ? failures : problems;
        into.push(...document.issues.filter((issue) => issue.code !== "canceled" && issue !== cause)
            .map((issue) => summaryProblem(issue, issue.source ?? document.sources[0])));
    }
    const destinationRefusal = outcome.documents.length === 0 && [RUN_OUTCOME.incomplete, RUN_OUTCOME.invalidRequest].includes(outcome.state)
        ? outcome.issues.find(({ code }) => DESTINATION_REFUSALS.has(code)) : undefined;
    problems.push(...outcome.issues.filter((issue) => issue !== destinationRefusal && issue.code !== "canceled" && issue.code !== "no-images")
        .map((issue) => summaryProblem(issue, issue.source ?? "")));
    return { kind: summaryKind(outcome, counts), counts,
        saved: Array.from(folders, ([folder, outputs]) => ({ folder, outputs })), failures, recoveries, problems, destinationRefusal,
        notStarted: counts["not-started"], refusals: outcome.rejected };
}
module.exports = { summarizeRun };
