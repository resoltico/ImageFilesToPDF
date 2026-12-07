"use strict";
const { message } = require("../core/messages.js");
const { ISSUE } = require("../core/outcomes.js");
const { OperationError, UserCanceled } = require("../core/errors.js");

function removeOwned(job, path) {
    const outcome = job.operations.removeFile(path);
    if (outcome.state !== "failed") { return true; }
    job.cleanupIssues.push({ ...outcome.issue, source: path });
    return false;
}

function requireReleasedResources(job) {
    if (job.cleanupIssues.length > 0) {
        const error = job.cleanupIssues.some((issue) => issue.code === ISSUE.canceled)
            ? new UserCanceled({ issues: job.cleanupIssues.slice() }) : new OperationError(message("ownedWorkReleaseFailed"), { issues: job.cleanupIssues.slice() });
        throw error;
    }
}
function aggregateWorkspaceCleanup(job, documents, issues) {
    const paths = new Map();
    function collect(issue) {
        const path = issue.diagnostic?.path ?? issue.source;
        if (issue.code !== ISSUE.cleanup || typeof path !== "string" ||
            (path !== job.workspace && !path.startsWith(`${job.workspace}/`))) { return true; }
        const detail = issue.diagnostic?.message ?? issue.message;
        paths.set(JSON.stringify([path, detail]), { path, message: detail });
        return false;
    }
    const diagnostics = job.progress.diagnostics.filter(collect);
    job.progress.diagnostics.splice(0, job.progress.diagnostics.length, ...diagnostics);
    issues.splice(0, issues.length, ...issues.filter(collect));
    for (const document of documents) { document.issues = document.issues.filter(collect); }
    if (paths.size > 0) {
        job.progress.diagnostics.push({ kind: "workspace-cleanup", message: message("workspaceCleanupDiagnostic"), problems: [...paths.values()] });
    }
}

module.exports = { removeOwned, requireReleasedResources, aggregateWorkspaceCleanup };
