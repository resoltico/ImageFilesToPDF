"use strict";

const { documentPlan } = require("../core/document-plan.js");
const { isSeparateMode } = require("../core/settings.js");
const { dirname } = require("../core/paths.js");
const { distinctTargets } = require("../core/naming.js");
const { issueMessage } = require("../core/messages.js");
const { ISSUE } = require("../core/outcomes.js");
const { OperationError } = require("../core/errors.js");
const { TARGET_KIND, TARGET_OCCUPANCY, targetKindFor } = require("../core/plan-diagnostics.js");

function directoryOf(destination) {
    return destination.kind === "file" ? dirname(destination.path) : `${destination.path.replace(/\/+$/u, "")}/`;
}

function parentOf(names, path) {
    try { return names.inspectParent(path); }
    catch (error) {
        if (!(error instanceof OperationError) && typeof error?.code !== "string") { throw error; }
        const denied = ["EACCES", "EPERM", "EROFS"].includes(error.code);
        const issue = issueMessage(denied ? "destination-denied" : "destination-unavailable",
            "planning", denied ? "destinationDenied" : "destinationUnavailable", { path });
        throw new OperationError(issue.message, { issues: [issue], cause: error });
    }
}

function requireParentMatch(path, current, expected) {
    if (expected && current !== expected) {
        const issue = issueMessage("destination-changed", "planning", "destinationChanged", { path });
        throw new OperationError(issue.message, { issues: [issue] });
    }
}

function requirePlanParent(names, destination, expected) {
    if (expected) {
        const path = directoryOf(destination);
        requireParentMatch(path, parentOf(names, path), expected);
    }
}

function collisionIssues(names, documents) {
    return documents.filter(({ destination }) => names.occupied(destination))
        .map(({ destination: path }) => issueMessage(ISSUE.outputExists, "publication", "outputExists", { path }));
}

function observeOccupancy(names, path) {
    try { return names.occupied(path) ? TARGET_OCCUPANCY.occupied : TARGET_OCCUPANCY.available; }
    catch (error) {
        if (!["EACCES", "EPERM", "ENOTDIR", "ENAMETOOLONG", "EIO"].includes(error?.code)) { throw error; }
        return TARGET_OCCUPANCY.unknown;
    }
}

/** Plan estimates use ordinal name equivalence. Execution measures the actual filesystem. */
function advisoryTargets(targets) {
    const taken = new Set();
    return distinctTargets(targets, (path) => {
        if (taken.has(path)) { return false; }
        taken.add(path);
        return true;
    });
}

function advisoryGroups(sources, separateName) {
    const groups = new Map();
    return sources.map((source) => {
        const name = source.folder + separateName(source);
        if (!groups.has(name)) { groups.set(name, groups.size); }
        return groups.get(name);
    });
}

function advise(names, kind, documents) {
    const targets = documents.map(({ destination: path }) => ({ kind, path, occupancy: observeOccupancy(names, path) }));
    const fixed = kind === TARGET_KIND.file || (kind === TARGET_KIND.directory && documents.length === 1);
    const issues = fixed ? targets.filter(({ occupancy }) => occupancy === TARGET_OCCUPANCY.occupied)
        .map(({ path }) => issueMessage(ISSUE.outputExists, "publication", "outputExists", { path })) : [];
    return { documents, targets, issues };
}

function planDocuments(settings, selection, { destination, timestamp, advisory, previewParent }, ports) {
    const { destinationNames: names, outputName: separateName } = ports;
    const { images } = selection;
    const exact = destination.kind !== "beside-sources";
    const folder = exact ? directoryOf(destination) : null;
    const exactParent = exact ? parentOf(names, folder) : null;
    requireParentMatch(folder, exactParent, previewParent);
    const separate = isSeparateMode(settings);
    const scope = destination.kind === "directory" ? images.map((image) => ({ ...image, folder })) : images;
    const group = advisory ? () => advisoryGroups(scope, separateName) : () => names.groups(scope);
    const nameGroups = separate ? group() : null;
    let documents = documentPlan(settings, images, timestamp, { destination, nameGroups, separateName });
    if (destination.kind === "directory") {
        const targets = documents.map((document) => document.destination);
        const distinct = advisory ? advisoryTargets(targets) : names.distinct(folder, exactParent, targets);
        documents = documents.map((document, index) => ({ ...document, destination: distinct[index] }));
    }
    if (advisory) { return { ...advise(names, targetKindFor(destination.kind), documents), exactParent }; }
    if (!exact) { return { documents, issues: [] }; }
    const issues = collisionIssues(names, documents);
    requirePlanParent(names, destination, exactParent);
    return { documents: documents.map((document) => ({ ...document, exactParent })), issues };
}

module.exports = { planDocuments, requirePlanParent };
