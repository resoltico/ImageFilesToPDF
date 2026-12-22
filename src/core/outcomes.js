"use strict";
const { OperationError, errorMessage, commandOf, isUserCanceled } = require("./errors.js");

/** @typedef {{state:"saved"|"recovered"|"failed"|"canceled"|"not-started", sources:string[], pages:number, issues:Object[], output?:string, recovery?:string, fatal?:boolean, diagnostics?:Object[]}} DocumentOutcome */
const { selectionEvidence } = require("./selection-policy.js");
const { issueMessage } = require("./messages.js");
const ISSUE = Object.freeze({ operation: "operation", fault: "fault", canceled: "canceled",
    cleanup: "cleanup", writer: "writer", validation: "validation", workspace: "workspace", outputExists: "output-exists", publication: "publication", publicationUncertain: "publication-uncertain", recovery: "recovery",
    protocol: "protocol", unconfirmedOutcome: "outcome-unconfirmed", nativeTimeout: "native-timeout" });
const RUN_OUTCOME = Object.freeze({ complete: "complete", incomplete: "incomplete", canceled: "canceled",
    invalidRequest: "invalid-request", setupFailed: "setup-failed" });
const DOCUMENT_OUTCOME = Object.freeze({
    saved: "saved", recovered: "recovered", failed: "failed", canceled: "canceled", notStarted: "not-started"
});
const DOCUMENT_OUTPUT = Object.freeze({ [DOCUMENT_OUTCOME.saved]: "output", [DOCUMENT_OUTCOME.recovered]: "recovery" });

function errorCode(error) {
    if (isUserCanceled(error)) { return ISSUE.canceled; }
    if (error?.evidence === ISSUE.nativeTimeout) { return ISSUE.nativeTimeout; }
    if (error?.cause instanceof TypeError || error?.cause instanceof ReferenceError) { return ISSUE.fault; }
    return error instanceof OperationError ? ISSUE.operation : ISSUE.fault;
}

function readableIssues(error, stage) {
    const issues = error?.issues;
    if (Array.isArray(issues) && issues.length > 0 && issues.every((issue) => issue && typeof issue.code === "string")) { return issues; }
    const code = issues === undefined ? errorCode(error) : ISSUE.fault;
    if (code !== ISSUE.canceled) {
        return [{ code, stage, params: error?.params ?? {}, message: errorMessage(error),
            diagnostic: { ...error?.diagnostic, command: commandOf(error), stack: error?.stack ?? "" } }];
    }
    const command = commandOf(error);
    const diagnostic = { ...error.diagnostic, ...(command ? { command } : {}), ...(error.stack ? { stack: error.stack } : {}) };
    return [{ code, stage, params: error.params ?? {}, message: errorMessage(error),
        ...(Object.keys(diagnostic).length ? { diagnostic } : {}) }];
}

function issuesOf(error, stage) {
    try { return readableIssues(error, stage); }
    catch { return [issueMessage(ISSUE.fault, stage, "failureDetailsUnreadable")]; }
}

function documentIssues(error, stage) {
    const issues = issuesOf(error, stage);
    if (stage === "writing") {
        return issues.map((issue) => [ISSUE.fault, ISSUE.operation].includes(issue.code)
            ? { ...issueMessage(ISSUE.writer, stage, "pdfWriterFailed"), diagnostic: { ...issue.diagnostic, message: issue.message } }
            : issue);
    }
    if (stage === "validation") {
        return issues.map((issue) => issue.code === ISSUE.operation ? { ...issue, code: ISSUE.validation } : issue);
    }
    return issues;
}

/** A failure's issues for their codes, messages and diagnostics, where the caller reports no stage. */
function failureIssues(error) {
    return issuesOf(error, undefined);
}

function hasFatalIssue(issues) {
    return issues.some((issue) => [ISSUE.fault, ISSUE.cleanup, ISSUE.writer, ISSUE.workspace].includes(issue.code));
}

/** Saved paths/source mappings are authoritative; rendered-page counts never imply publication. */
function runOutcome(documents = [], rejected = [], issues = [], diagnostics = []) {
    const undone = documents.some((document) => document.state !== DOCUMENT_OUTCOME.saved);
    const stopped = issues.some((issue) => issue.code === ISSUE.canceled) || documents.some((document) => document.state === DOCUMENT_OUTCOME.canceled || document.issues.some((issue) => issue.code === ISSUE.canceled));
    let state = RUN_OUTCOME.complete;
    if (undone || documents.some((document) => document.issues.length > 0) || rejected.length > 0 || issues.length > 0 || documents.length === 0) { state = RUN_OUTCOME.incomplete; }
    if (stopped && (undone || documents.length === 0)) { state = RUN_OUTCOME.canceled; }
    if (documents.length === 0) {
        if (issues.some((issue) => issue.code !== ISSUE.canceled && ["settings", "request"].includes(issue.stage))) { state = RUN_OUTCOME.invalidRequest; }
        else if (!stopped && issues.some((issue) => issue.stage === "setup")) { state = RUN_OUTCOME.setupFailed; }
    }
    return { state, documents, rejected, issues, diagnostics };
}
function noImagesIssue() {
    return issueMessage("no-images", "selection", "noImagesAdmitted");
}

function failedRun(error, outcome = null) {
    if (outcome && isUserCanceled(error)) { return outcome; }
    return { ...selectionEvidence(), settings: null, ...outcome, ...runOutcome(outcome?.documents ?? [], outcome?.rejected ?? [],
        [...(outcome?.issues ?? []), ...issuesOf(error, outcome ? "reporting" : "setup")], outcome?.diagnostics ?? []) };
}

function protocolFailure(fault, receipt = { ...selectionEvidence(), documents: [], settings: null, diagnostics: [], issues: [] }) {
    const retain = ({ code }) => code !== ISSUE.canceled && code !== ISSUE.protocol;
    const documents = receipt.documents.map((document) => ({
        ...document,
        state: document.state === DOCUMENT_OUTCOME.canceled ? DOCUMENT_OUTCOME.failed : document.state,
        issues: document.issues.filter(retain)
    }));
    return { ...receipt, state: RUN_OUTCOME.incomplete, documents, issues: [...receipt.issues.filter(retain), ...fault.issues] };
}

function isClientProtocolRefusal(receipt) {
    return receipt.state === RUN_OUTCOME.incomplete &&
        receipt.issues.some(({ code, messageId }) => code === ISSUE.protocol && messageId === "clientProtocolRefused");
}

module.exports = { documentIssues, failureIssues, hasFatalIssue, ISSUE, RUN_OUTCOME, DOCUMENT_OUTCOME, DOCUMENT_OUTPUT, issuesOf, runOutcome, noImagesIssue, failedRun, protocolFailure, isClientProtocolRefusal };
