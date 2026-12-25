"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { randomUUID } = require("node:crypto");
const { OperationError } = require("../core/errors.js");
const { message } = require("../core/messages.js");
const { RECOVERY_JOURNAL_VERSION, WORKSPACE_RETENTION, retentionMarker } = require("../core/workspaces.js");
const { basename } = require("../core/paths.js");
const { BIGINT } = require("./path-observation.js");

const SINGLE_LINK = 1n;
const JOURNAL_LIMIT = 1048576n;
const STAGING_NAME = /^\.ImageFilesToPDF-[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/u;
const ENTRY_IDENTITY = /^-?\d+:[1-9]\d*:-?\d+$/u;
const DIRECTORY_IDENTITY = /^-?\d+:[1-9]\d*$/u;
const PDF_NAME = /^staged-\d+\.pdf$/u;
const PRIVATE_FILE_MODE = 0o600;
const UNSUPPORTED_JOURNAL = "unsupported-workspace-journal";

function absolute(value) { return typeof value === "string" && path.isAbsolute(value) && !value.includes("\0"); }
function validIdentity(value) { return typeof value === "string" && ENTRY_IDENTITY.test(value); }
function validVolume(volume) {
    return volume === null || typeof volume?.uuid === "string" && volume.uuid.length > 0 && typeof volume.root === "boolean";
}
function validClaim(value) {
    if (!value) { return false; }
    return absolute(value.path) && (value.strategy === "exclusive-create"
        ? validIdentity(value.parentIdentity) && validVolume(value.volume)
        : ["hard-link", "exclusive-rename"].includes(value.strategy) && typeof value.parentIdentity === "string" && DIRECTORY_IDENTITY.test(value.parentIdentity));
}
function validStaging(value) {
    return absolute(value?.directory) && STAGING_NAME.test(basename(value.directory)) &&
        validIdentity(value.parentIdentity) &&
        validVolume(value.volume) &&
        (value.owned === "" || validIdentity(value.owned)) && (value.fileIdentity === undefined || validIdentity(value.fileIdentity));
}

function validPdfFacts(value, minimum = 1) {
    return typeof value?.identity === "string" && value.identity.length > 0 &&
        Number.isSafeInteger(value.size) && value.size >= minimum && typeof value.version === "string" &&
        (value.entryIdentity === null || validIdentity(value.entryIdentity));
}

function validPublished(value) {
    return absolute(value?.path) && validPdfFacts(value.original) && validPdfFacts(value.publicCopy) &&
        (value.volumeUUID === null || typeof value.volumeUUID === "string" && value.volumeUUID.length > 0 && Boolean(value.publicCopy.entryIdentity));
}

function validPages(value) {
    return value === null || Number.isSafeInteger(value) && value >= 1;
}

function parseJournal(text, directory) {
    try { return JSON.parse(text); }
    catch (error) { throw new OperationError(message("workspaceJournalUnreadable", { path: directory }), { cause: error }); }
}

function validPending(value) {
    return value.validationPending === undefined || value.validationPending === true && value.published === undefined &&
        value.claim === null && value.discarded === undefined && !value.recoveryClaim && value.staging.length === 0;
}

function validJournal(value, marker) {
    return !(value?.version !== RECOVERY_JOURNAL_VERSION || typeof value.file !== "string" || !PDF_NAME.test(value.file) || retentionMarker(value.file) !== marker ||
        !absolute(value.intended) || !validPages(value.pages) ||
        !(value.claim === null || validClaim(value.claim)) ||
        (value.published !== undefined && !validPublished(value.published)) ||
        (value.discarded !== undefined && (!validPdfFacts(value.discarded, 0) || value.published !== undefined)) ||
        (value.recoveryClaim !== undefined && value.recoveryClaim !== null && !validClaim(value.recoveryClaim)) ||
        !Array.isArray(value.staging) || !value.staging.every(validStaging) || !validPending(value));
}

function readJournal(directory, marker = WORKSPACE_RETENTION) {
    const file = `${directory}/${marker}`;
    const stat = fs.lstatSync(file, { ...BIGINT, throwIfNoEntry: false });
    if (!stat) { return null; }
    if (!stat.isFile() || stat.nlink !== SINGLE_LINK || stat.size > JOURNAL_LIMIT) {
        throw new OperationError(message("workspaceJournalUnreadable", { path: directory }));
    }
    const value = parseJournal(fs.readFileSync(file, "utf8"), directory);
    if (Number.isSafeInteger(value?.version) && value.version !== RECOVERY_JOURNAL_VERSION) {
        throw new OperationError(message("workspaceJournalUnsupported", { path: directory, version: value.version }), { evidence: UNSUPPORTED_JOURNAL });
    }
    if (!validJournal(value, marker)) { throw new OperationError(message("workspaceJournalUnreadable", { path: directory })); }
    return value;
}

function writeNew(file, text) {
    const fd = fs.openSync(file, "wx", PRIVATE_FILE_MODE);
    try { fs.writeFileSync(fd, text, "utf8"); fs.fsyncSync(fd); }
    finally { fs.closeSync(fd); }
}

function writeReplacement(directory, marker, record) {
    const next = JSON.stringify(record);
    const file = `${directory}/${marker}`;
    const pending = `${file}.${randomUUID()}`;
    writeNew(pending, next);
    try { fs.renameSync(pending, file); }
    finally { fs.rmSync(pending, { force: true }); }
}

function updateJournal(directory, change, marker = WORKSPACE_RETENTION) {
    if (!directory) { throw new OperationError(message("workspaceOwnershipUnknown")); }
    const record = readJournal(directory, marker);
    if (!record) { throw new OperationError(message("workspaceJournalUnreadable", { path: directory })); }
    writeReplacement(directory, marker, change(record));
}

function replaceUnreadableJournal(directory, marker, record) {
    if (!directory) { throw new OperationError(message("workspaceOwnershipUnknown")); }
    if (!validJournal(record, marker)) { throw new OperationError(message("workspaceJournalUnreadable", { path: directory })); }
    writeReplacement(directory, marker, record);
}

function rememberStaging(record, area) {
    const other = record.staging.filter((entry) => entry.directory !== area.directory);
    return { ...record, staging: [...other, {
        directory: area.directory, parentIdentity: area.parentIdentity, volume: area.volume, owned: area.owned, fileIdentity: area.fileIdentity
    }] };
}

function forgetStaging(record, area) {
    return { ...record, staging: record.staging.filter(({ directory }) => directory !== area.directory) };
}

module.exports = { UNSUPPORTED_JOURNAL, readJournal, writeNew, updateJournal, replaceUnreadableJournal, rememberStaging, forgetStaging };
