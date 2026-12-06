"use strict";

const { documentPlan } = require("../core/document-plan.js");
const { dirname } = require("../core/paths.js");
const { PathRefusal, PATH_PROBLEM } = require("../core/path-refusal.js");
const { destinationPathIssue } = require("../core/conversion-request.js");
const { issueMessage } = require("../core/messages.js");
const { ISSUE } = require("../core/outcomes.js");
const { OperationError } = require("../core/errors.js");
const { TARGET_KIND, TARGET_OCCUPANCY, TARGET_OCCUPANT, targetKindFor } = require("../core/plan-diagnostics.js");

function directoryOf(destination) {
    return destination.kind === "file" ? dirname(destination.path) : `${destination.path.replace(/\/+$/u, "")}/`;
}

function parentOf(names, path) {
    try { return names.inspectParent(path); }
    catch (error) {
        const native = { EACCES: PATH_PROBLEM.unreadable, EPERM: PATH_PROBLEM.unreadable, EROFS: PATH_PROBLEM.readOnly,
            ENOENT: PATH_PROBLEM.missing, ENOTDIR: PATH_PROBLEM.notDirectory, ENAMETOOLONG: PATH_PROBLEM.unexaminable,
            ELOOP: PATH_PROBLEM.unexaminable, EIO: PATH_PROBLEM.unreadable };
        let problem = native[error?.code];
        if (error instanceof PathRefusal) { ({ problem } = error); }
        if (error instanceof OperationError) { problem = PATH_PROBLEM.unexaminable; }
        if (!problem) { throw error; }
        const issue = destinationPathIssue(problem, path);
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
    try {
        const occupant = names.occupant(path);
        return { occupant, occupancy: occupant ? TARGET_OCCUPANCY.occupied : TARGET_OCCUPANCY.available };
    }
    catch (error) {
        if (!["EACCES", "EPERM", "ENOTDIR", "ENAMETOOLONG", "EIO"].includes(error?.code)) { throw error; }
        return { occupancy: TARGET_OCCUPANCY.unknown };
    }
}

function advise(names, kind, documents) {
    const issues = [];
    const targets = documents.map(({ target }) => {
        const { path } = target;
        const { occupancy, occupant } = observeOccupancy(names, path);
        if (kind === TARGET_KIND.file && occupancy === TARGET_OCCUPANCY.occupied) {
            const wording = occupant === TARGET_OCCUPANT.directory ? "destinationFolderExists" : "outputExists";
            issues.push(issueMessage(ISSUE.outputExists, "publication", wording, { path }));
        }
        return { ...target, occupancy };
    });
    return { documents, targets, issues };
}

function planDocuments(settings, selection, { destination, timestamp, advisory, previewParent }, ports) {
    const { destinationNames: names, outputName: separateName } = ports;
    const { images } = selection;
    const exact = destination.kind !== "beside-sources";
    const folder = exact ? directoryOf(destination) : null;
    const exactParent = exact ? parentOf(names, folder) : null;
    requireParentMatch(folder, exactParent, previewParent);
    const kind = targetKindFor(destination.kind);
    const documents = documentPlan(settings, images, timestamp, { destination, separateName }).map(({ sources, destination: path }) => ({
        sources, target: { kind, path }, exactParent, exactFile: destination.kind === "file"
    }));
    if (!advisory) { requirePlanParent(names, destination, exactParent); }
    if (advisory && !exact) {
        for (const directory of new Set(documents.map(({ target }) => dirname(target.path)))) { parentOf(names, directory); }
    }
    if (advisory || destination.kind === "file") {
        return { ...advise(names, kind, documents), exactParent };
    }
    return { documents, issues: [], exactParent };
}

module.exports = { planDocuments, requirePlanParent };
