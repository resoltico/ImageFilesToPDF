"use strict";

const { documentPlan } = require("../core/document-plan.js");
const { isSeparateMode } = require("../core/settings.js");
const { dirname } = require("../core/paths.js");
const { distinctTargets } = require("../core/naming.js");
const { issueMessage, message } = require("../core/messages.js");
const { ISSUE } = require("../core/outcomes.js");
const { OperationError } = require("../core/errors.js");
const { provisionalOccupancy } = require("../core/plan-diagnostics.js");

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

function collisionIssues(names, documents) {
    return documents.filter(({ destination }) => names.occupied(destination))
        .map(({ destination: path }) => issueMessage(ISSUE.outputExists, "publication", "outputExists", { path }));
}

function occupancyDiagnostics(names, documents) {
    return documents.flatMap(({ destination: path }) => {
        try { return names.occupied(path) ? [provisionalOccupancy(path, true)] : []; }
        catch (error) {
            if (!["EACCES", "EPERM", "ENOTDIR", "ENAMETOOLONG", "EIO"].includes(error?.code)) { throw error; }
            return [provisionalOccupancy(path, false)];
        }
    });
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

function planDocuments(settings, selection, { destination, timestamp, advisory }, ports) {
    const { destinationNames: names, outputName: separateName } = ports;
    const { images } = selection;
    const exact = destination.kind !== "beside-sources";
    const folder = exact ? directoryOf(destination) : null;
    const exactParent = exact ? parentOf(names, folder) : null;
    const separate = isSeparateMode(settings);
    const provisionalNames = advisory && separate && images.length > 1;
    const scope = destination.kind === "directory" ? images.map((image) => ({ ...image, folder })) : images;
    const group = advisory ? () => advisoryGroups(scope, separateName) : () => names.groups(scope);
    const nameGroups = separate ? group() : null;
    let documents = documentPlan(settings, images, timestamp, { destination, nameGroups, separateName });
    if (destination.kind === "directory") {
        const targets = documents.map((document) => document.destination);
        const distinct = advisory ? advisoryTargets(targets) : names.distinct(folder, exactParent, targets);
        documents = documents.map((document, index) => ({ ...document, destination: distinct[index] }));
    }
    const issues = exact && !provisionalNames ? collisionIssues(names, documents) : [];
    const diagnostics = provisionalNames ? occupancyDiagnostics(names, documents) : [];
    if (!advisory && exact) {
        if (exactParent !== parentOf(names, folder)) {
            throw new OperationError(message("destinationChanged", { path: folder }));
        }
        documents = documents.map((document) => ({ ...document, exactParent }));
    }
    return { documents, issues, diagnostics, provisionalNames };
}

module.exports = { planDocuments };
