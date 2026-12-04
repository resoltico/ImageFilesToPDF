"use strict";

const { documentPlan } = require("../core/document-plan.js");
const { dirname } = require("../core/paths.js");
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
        if (!(error instanceof OperationError) && !["EACCES", "EPERM", "EROFS", "ENOENT", "ENOTDIR", "ENAMETOOLONG", "ELOOP", "EIO"].includes(error?.code)) { throw error; }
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

function observeOccupancy(names, path) {
    try { return names.occupied(path) ? TARGET_OCCUPANCY.occupied : TARGET_OCCUPANCY.available; }
    catch (error) {
        if (!["EACCES", "EPERM", "ENOTDIR", "ENAMETOOLONG", "EIO"].includes(error?.code)) { throw error; }
        return TARGET_OCCUPANCY.unknown;
    }
}

function advise(names, kind, documents) {
    const targets = documents.map(({ destination: path }) => ({ kind, path, occupancy: observeOccupancy(names, path) }));
    const fixed = kind === TARGET_KIND.file;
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
    const documents = documentPlan(settings, images, timestamp, { destination, separateName }).map((document) => ({
        ...document, exactParent, exactFile: destination.kind === "file"
    }));
    if (!advisory) { requirePlanParent(names, destination, exactParent); }
    if (advisory || destination.kind === "file") {
        return { ...advise(names, targetKindFor(destination.kind), documents), exactParent };
    }
    return { documents, issues: [], exactParent };
}

module.exports = { planDocuments, requirePlanParent };
