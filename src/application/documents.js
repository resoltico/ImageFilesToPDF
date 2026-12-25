"use strict";
const { issueMessage, issueMessages } = require("../core/messages.js");
const { IssueError, UserCanceled, isUserCanceled } = require("../core/errors.js");
const { ISSUE, issuesOf, documentIssues, failureIssues, hasFatalIssue } = require("../core/outcomes.js");
const { INVALID_PDF } = require("../core/pdf-validation.js");

const MAX_CAPTURE_BYTES = 67108864;
function closePreparations(slots) {
    const issues = [];
    for (const slot of slots) {
        try { slot?.close(); }
        catch (error) {
            issues.push(...issuesOf(error, "cleanup").map((issue) => ({ ...issue, code: ISSUE.cleanup })));
        }
    }
    return issues;
}

function requireUninterrupted(context, group, results) {
    const interrupted = results.findIndex((result) => result.status === "rejected" &&
        (isUserCanceled(result.reason) || hasFatalIssue(failureIssues(result.reason))));
    if (interrupted >= 0) {
        Object.assign(context, { stage: "preparation", source: group[interrupted][1].path });
        throw results[interrupted].reason;
    }
}

async function inspectedCaptures(ports, slots, results) {
    const captures = results.flatMap((result) => result.status === "fulfilled" ? [result.value] : []);
    if (captures.length === 0) { return results; }
    const facts = await ports.inspect(captures);
    let inspected = 0;
    return Promise.allSettled(results.map(async (outcome, offset) => {
        if (outcome.status === "rejected") { throw outcome.reason; }
        const report = { capture: outcome.value, facts: facts[inspected] };
        inspected += 1;
        return await ports.verify(slots[offset], report);
    }));
}

async function prepareCaptured(ports, context, group, { writer, slots, results }) {
    requireUninterrupted(context, group, results);
    Object.assign(context, { stage: "preparation", source: group[0][1].path });
    const inspected = await inspectedCaptures(ports, slots, results);
    requireUninterrupted(context, group, inspected);
    for (const [offset, outcome] of inspected.entries()) {
        const [index, source] = group[offset];
        Object.assign(context, { stage: "preparation", source: source.path });
        if (outcome.status === "rejected") { throw outcome.reason; }
        ports.beginning(source, index, context.documentIndex);
        const page = await ports.prepare(source, index, slots[offset], outcome.value);
        context.record.pages += 1;
        context.page = page.path;
        context.stage = "writing";
        await writer.append(page);
        if (page.hasSourceMetadata) { context.metadataPages += 1; }
        Object.assign(context, { stage: "cleanup", page: undefined });
        ports.remove(page.path);
        ports.prepared();
    }
}

async function prepareGroup(ports, context, writer, group) {
    const slots = [];
    ports.capturing(context.documentIndex + group[0][0]);
    const results = await Promise.allSettled(group.map(async ([index, source], offset) => {
        const slot = ports.capture(source, index);
        slots[offset] = slot;
        return await slot.ready;
    }));
    try { await prepareCaptured(ports, context, group, { writer, slots, results }); }
    catch (error) {
        context.record.issues.push(...closePreparations(slots));
        throw error;
    }
    const issues = closePreparations(slots);
    if (issues.length > 0) { throw new IssueError(issueMessages(issues), { issues }); }
}

async function prepareDocument(ports, plan, context, writer) {
    let group = [];
    let bytes = 0;
    for (const [index, source] of plan.sources.entries()) {
        const size = Number(source.admission?.size ?? 0);
        if (group.length > 0 && (group.length >= ports.parallelism || bytes + size > MAX_CAPTURE_BYTES)) {
            await prepareGroup(ports, context, writer, group);
            group = [];
            bytes = 0;
        }
        group.push([index, source]);
        bytes += size;
    }
    if (group.length > 0) { await prepareGroup(ports, context, writer, group); }
}

async function validateDocument(ports, plan, context) {
    context.stage = "validation";
    const { artifact, record } = context;
    artifact.state = "validating";
    const verified = await ports.validate(artifact.path, plan.sources.length, context.expectation);
    Object.assign(artifact, { verified });
    record.state = "validated";
    artifact.state = "validated";
}

function markFatal(record) {
    if (hasFatalIssue(record.issues)) { record.fatal = true; }
}

async function finishDocument(ports, plan, context) {
    await validateDocument(ports, plan, context);
    Object.assign(context, { stage: "publication" });
    const saved = await ports.publish(context.artifact.path, plan.target.path, { parent: plan.exactParent, exactFile: plan.exactFile });
    const output = saved.state === "saved" ? { output: saved.path, embeddedSourceMetadata: context.metadataPages } : {};
    Object.assign(context.record, { state: saved.state, ...output });
    if (saved.state === "saved" && context.artifact.verified?.pageFacts) {
        context.record.pageFacts = context.artifact.verified.pageFacts;
    }
    context.record.issues.push(...saved.issues);
    if (saved.diagnostics) { context.record.diagnostics = saved.diagnostics; }
    markFatal(context.record);
}

function resolveValidationFailure(context, error) {
    const { artifact, record } = context;
    if (artifact?.state === "validating") {
        if (error?.evidence === INVALID_PDF || isUserCanceled(error) && !hasFatalIssue(record.issues)) {
            artifact.state = "building";
        } else {
            record.issues.push(issueMessage(ISSUE.fault, "validation", "validationUnconfirmed", { path: artifact.path }));
        }
    }
}

function documentFailure(context, error) {
    const { record, stage } = context;
    record.issues.push(...documentIssues(error, stage).map((issue) => stage === "preparation"
        ? { ...issue, source: issue.source ?? context.source } : issue));
    if (record.state === "validated") {
        const recovery = error && Object.hasOwn(error, "recovery") ? error.recovery : undefined;
        if (typeof recovery === "string" && recovery.length > 0) {
            Object.assign(record, { state: "recovered", recovery, embeddedSourceMetadata: context.metadataPages });
            if (context.artifact.verified?.pageFacts) { record.pageFacts = context.artifact.verified.pageFacts; }
        } else if (recovery === undefined && error instanceof UserCanceled) {
            record.state = "canceled";
        } else {
            if (recovery !== null) {
                record.issues.push(issueMessage(ISSUE.fault, "publication", "publicationOriginalUnknown"));
            }
            record.state = "failed";
            record.fatal = true;
        }
    } else if (record.state !== "saved") {
        record.state = isUserCanceled(error) ? "canceled" : "failed";
        resolveValidationFailure(context, error);
    }
    markFatal(record);
}

function observeCompletion(ports, record) {
    try { ports.completed(record); }
    catch (error) { record.diagnostics = issuesOf(error, "observer"); }
}

function discardDisposable(ports, context) {
    if (context.page) {
        try { ports.remove(context.page); }
        catch (error) {
            context.record.issues.push(...issuesOf(error, "cleanup").map((issue) => ({ ...issue, code: ISSUE.cleanup })));
            context.record.fatal = true;
        }
    }
    if (context.artifact?.state === "building") {
        try { ports.remove(context.artifact.path); }
        catch (error) {
            context.artifact.state = "retained";
            context.record.issues.push(...issuesOf(error, "cleanup"));
            context.record.fatal = true;
        }
    }
}

function handleDocumentFailure(context, error) {
    try { documentFailure(context, error); }
    catch (failure) {
        context.record.issues.push(...issuesOf(failure, "failure-reporting"));
        context.record.fatal = true;
        if (context.record.state === "validated") {
            context.record.issues.push(issueMessage(ISSUE.fault, "publication", "publicationOriginalUnknown"));
        }
        if (!["saved", "recovered"].includes(context.record.state)) { context.record.state = "failed"; }
    }
}

/** Ports own native values and bytes. This executor owns document/resource sequencing. */
async function executeDocument(ports, plan, documentIndex) {
    // The record gains its state when the document settles, before anyone reads it.
    const context = { documentIndex, artifact: null, stage: "allocation",
        metadataPages: 0,
        record: { sources: plan.sources.map((source) => source.path), target: plan.target, pages: 0, embeddedSourceMetadata: 0, issues: [] } };
    try {
        context.artifact = ports.allocate(documentIndex);
        ports.retain(context.artifact.path, plan.target.path, plan.sources.length);
        context.stage = "writing";
        const expectation = await ports.write(context.artifact.path, plan.sources.length, async (writer) => {
            await prepareDocument(ports, plan, context, writer);
            Object.assign(context, { stage: "writing" });
        });
        Object.assign(context, { expectation });
        await finishDocument(ports, plan, context);
    } catch (error) {
        handleDocumentFailure(context, error);
    }
    finally { discardDisposable(ports, context); }
    observeCompletion(ports, context.record);
    return context.record;
}

async function executeDocuments(ports, plans, records = []) {
    let stopped = false;
    for (const [index, plan] of plans.entries()) {
        const record = stopped ? { state: "not-started", sources: plan.sources.map((source) => source.path), target: plan.target, pages: 0, embeddedSourceMetadata: 0, issues: [] }
            : await executeDocument(ports, plan, index);
        records.push(record);
        stopped ||= record.state === "canceled" || record.fatal || record.issues.some((issue) => issue.code === ISSUE.canceled);
    }
    return records;
}
module.exports = { executeDocuments };
