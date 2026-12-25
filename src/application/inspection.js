"use strict";
const { message } = require("../core/messages.js");
const { isUserCanceled } = require("../core/errors.js");
const { failureIssues, hasFatalIssue } = require("../core/outcomes.js");
const { sourceIssue, sourceFileIssue, sourceIssues, sourceRefusal, changedSourceIssue } = require("../core/source-policy.js");
const { admittedImages } = require("./admission.js");
const ACCESS_CHECK_INTERVAL = 32;

function expectedFailure(error) {
    if (isUserCanceled(error) || error?.diagnostic?.settlement === "uncertain" || hasFatalIssue(failureIssues(error))) { throw error; }
}

async function fileCandidates(ports, images, rejected) {
    const candidates = [];
    for (const [index, source] of images.entries()) {
        if (index % ACCESS_CHECK_INTERVAL === 0) { ports.accessed(index, images.length); }
        try {
            const file = await ports.fileFacts(source);
            const issue = sourceFileIssue(file);
            if (issue) { rejected.push(sourceRefusal(source.path, issue)); }
            else { candidates.push({ source, file }); }
        } catch (error) {
            expectedFailure(error);
            const [issue] = error.issues ?? [];
            rejected.push(sourceRefusal(source.path, issue ?? sourceIssue("unreadable", { unavailable: true }, { message: error.message })));
        }
    }
    return candidates;
}

async function inspectWithFallback(ports, batch, includeResult, fallbackProgress) {
    let facts = null;
    try { facts = await ports.inspect(batch); }
    catch (error) {
        expectedFailure(error);
        for (const [index, entry] of batch.entries()) {
            fallbackProgress?.(index);
            includeResult(entry, await ports.inspectOne(entry));
        }
        return;
    }
    if (facts.length !== batch.length) { throw new Error(message("inspectionIncomplete")); }
    batch.forEach((entry, index) => includeResult(entry, facts[index]));
}

function inspectBatch(ports, batch, completed, includeResult) {
    return inspectWithFallback(ports, batch, includeResult, (index) => ports.checked(completed + index));
}

function include(checked, entry, image, rejected) {
    const issues = sourceIssues(image);
    if (issues.length > 0) { rejected.push(sourceRefusal(entry.source.path, issues[0])); }
    else {
        checked.add({ ...entry.source, admission: { identity: entry.file.identity, version: entry.file.version, size: entry.file.size, image } });
    }
}

/** Content refusals are settled before consent. Capture inspection remains independent. */
async function inspectSelection(ports, selection, order) {
    if (selection.images.length === 0) { return selection; }
    const { rejected } = selection;
    const images = admittedImages(selection, order);
    ports.begin(selection.images.length);
    const candidates = await fileCandidates(ports, selection.images, rejected);
    const identities = new Map();
    for (const entry of candidates) {
        const { identity } = entry.file;
        const aliases = identities.get(identity);
        if (!aliases) { identities.set(identity, [entry]); }
        else if (aliases[0].file.version === entry.file.version) { aliases.push(entry); }
        else { rejected.push(sourceRefusal(entry.source.path, changedSourceIssue(entry.source.path))); }
    }
    const representatives = Array.from(identities.values(), ([first]) => first);
    let completed = selection.images.length - representatives.length;
    ports.checked(completed);
    for (const batch of ports.batches(representatives)) {
        await inspectBatch(ports, batch, completed, (entry, facts) => {
            for (const alias of identities.get(entry.file.identity)) { include(images, alias, facts, rejected); }
        });
        completed += batch.length;
        ports.checked(completed);
    }
    return images.finish();
}
module.exports = { inspectSelection, inspectWithFallback };
