"use strict";
const { message } = require("../core/messages.js");
const { OperationError } = require("../core/errors.js");
const { ISSUE } = require("../core/outcomes.js");
const { releaseArtifact } = require("../core/artifacts.js");
const { RECOVERY_JOURNAL_VERSION, retentionMarker, isRetentionMarker } = require("../core/workspaces.js");
const { basename } = require("../core/paths.js");

function retainCandidate(job, staged, intended, pages) {
    const file = basename(staged);
    job.storage.write(`${job.workspace}/${retentionMarker(file)}`, JSON.stringify({
        version: RECOVERY_JOURNAL_VERSION, file, intended, pages, claim: null, staging: [], validationPending: true
    }));
}

function removeRetention(job, markers) {
    for (const marker of markers) {
        try { job.storage.remove(`${job.workspace}/${marker}`); }
        catch (error) {
            const wording = message("retentionMarkerRemovalFailed");
            const failure = new OperationError(wording, { cause: error, issues: [{ code: ISSUE.cleanup, stage: "cleanup", params: {}, message: wording, diagnostic: { path: job.workspace } }] });
            throw failure;
        }
    }
}

function clearRetention(job) {
    removeRetention(job, job.storage.entries(job.workspace).filter(isRetentionMarker));
}

function releaseOwnedArtifact(job, path) {
    const marker = retentionMarker(basename(path));
    if (job.storage.hasPendingStaging(marker)) { return; }
    releaseArtifact(job.artifacts, path);
    removeRetention(job, job.storage.entries(job.workspace).filter((entry) => entry === marker));
}

module.exports = { retainCandidate, clearRetention, releaseOwnedArtifact };
