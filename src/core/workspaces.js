"use strict";
const WORKSPACE_RETENTION = "retain";
const RECOVERY_JOURNAL_VERSION = 8;
const WORKSPACE_PREFIX = "run-";
const WORKSPACE_SUFFIX = /^[A-Za-z0-9]{6}$/u;

function retentionMarker(file) {
    return file === "staged-0.pdf" ? WORKSPACE_RETENTION : `${WORKSPACE_RETENTION}-${file}`;
}

function fileForRetentionMarker(marker) {
    return marker === WORKSPACE_RETENTION ? "staged-0.pdf" : marker.slice(WORKSPACE_RETENTION.length + 1);
}

function isRetentionMarker(name) {
    return name === WORKSPACE_RETENTION || /^retain-staged-\d+\.pdf$/u.test(name);
}

function isWorkspaceName(name) { return name.startsWith(WORKSPACE_PREFIX) && WORKSPACE_SUFFIX.test(name.slice(WORKSPACE_PREFIX.length)); }

function validWorkspaceOwner(owner) {
    return Boolean(owner) && Number.isSafeInteger(owner.pid) && owner.pid > 0 &&
        typeof owner.started === "string" && owner.started.trim().length > 0;
}

module.exports = { WORKSPACE_RETENTION, RECOVERY_JOURNAL_VERSION, WORKSPACE_PREFIX, retentionMarker, fileForRetentionMarker, isRetentionMarker, isWorkspaceName, validWorkspaceOwner };
