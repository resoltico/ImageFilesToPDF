"use strict";
const { message } = require("../core/messages.js");
const { OperationError } = require("../core/errors.js");
const { sourceIssues } = require("../core/source-policy.js");
const { inspectSelection, inspectWithFallback } = require("./inspection.js");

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

/** Captures are already verified and closed before any metadata command starts. */
async function inspectCaptures({ conversion, sources }, captures) {
    const entries = captures.map((capture) => ({ source: capture }));
    const facts = [];
    const ports = {
        inspect: (batch) => conversion.inspectBatch(sources, batch, true),
        async inspectOne({ source }) {
            sources.verifyCaptured(source);
            const factsForSource = await conversion.inspectOne(sources, { path: source.path, prefix: () => source.prefix }, true);
            sources.verifyCaptured(source);
            return factsForSource;
        }
    };
    for (const batch of conversion.batches(entries)) {
        for (const { source } of batch) { sources.verifyCaptured(source); }
        await inspectWithFallback(ports, batch, (unused, factsForSource) => facts.push(factsForSource));
        for (const { source } of batch) { sources.verifyCaptured(source); }
    }
    if (facts.length !== captures.length) { throw new Error(message("inspectionIncomplete")); }
    return facts;
}

function verifiedCapture({ path, identity, version }, facts, original) {
    const issues = sourceIssues(facts);
    if (issues.length > 0) {
        const issue = { ...issues[0], source: original };
        throw new OperationError(message("fileIssue", { path: original, reason: issue.message }), { issues: [issue] });
    }
    return { path, identity, version, ...facts };
}

module.exports = { inspectCandidates, inspectCaptures, verifiedCapture };
