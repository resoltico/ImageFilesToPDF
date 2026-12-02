"use strict";
const { message } = require("../core/messages.js");
const { OperationError } = require("../core/errors.js");
const { sourceIssues } = require("../core/source-policy.js");
const { inspectSelection } = require("./inspection.js");

function inspectCandidates(conversion, selection, context) {
    const { sources, progress, order } = context;
    const total = selection.images.length;
    return inspectSelection({
        begin: (count) => progress.expect({ units: count, images: count }),
        accessed: (done, count) => progress.checking(done, count, "progressCheckingAccess"),
        checked: (done) => progress.checking(done, total),
        fileFacts: async (entry) => ({ ...await sources.facts(entry.path, entry), readable: await sources.readable(entry.path) }),
        batches: conversion.batches,
        inspect: (entries) => conversion.inspectBatch(sources, entries),
        inspectOne: ({ source, file }) => conversion.inspectOne(sources,
            { path: source.path, prefix: () => sources.prefix(source.path, file) })
    }, selection, order);
}

/** The owned copy is always re-inspected, independently of admission. */
async function inspectCaptured(job, owned, original) {
    const { path, identity, version, prefix } = owned;
    const facts = await job.conversion.inspectOne(job.sources, { path, prefix: () => prefix });
    const issues = sourceIssues(facts);
    if (issues.length > 0) {
        const issue = { ...issues[0], source: original };
        const error = new OperationError(message("fileIssue", { path: original, reason: issue.message }), { issues: [issue] });
        throw error;
    }
    return { path, identity, version, ...facts };
}
module.exports = { inspectCandidates, inspectCaptured };
