"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { randomUUID } = require("node:crypto");
const { OperationError } = require("../core/errors.js");
const { message } = require("../core/messages.js");
const { WORKSPACE_RETENTION } = require("../core/workspaces.js");
const { basename } = require("../core/paths.js");
const { BIGINT } = require("./path-observation.js");

const SINGLE_LINK = 1n;
const JOURNAL_LIMIT = 1048576n;
const STAGING_NAME = /^\.ImageFilesToPDF-[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/u;
const PDF_NAME = /^staged-\d+\.pdf$/u;
const PRIVATE_FILE_MODE = 0o600;

function absolute(value) { return typeof value === "string" && path.isAbsolute(value) && !value.includes("\0"); }
function validStaging(value) {
    return absolute(value?.directory) && STAGING_NAME.test(basename(value.directory)) &&
        typeof value.owned === "string" && (value.fileIdentity === undefined || typeof value.fileIdentity === "string");
}

function parseJournal(text) {
    try { return JSON.parse(text); }
    catch (error) { throw new OperationError(message("workspaceJournalUnreadable"), { cause: error }); }
}

function readJournal(directory) {
    const file = `${directory}/${WORKSPACE_RETENTION}`;
    const stat = fs.lstatSync(file, { ...BIGINT, throwIfNoEntry: false });
    if (!stat) { return null; }
    if (!stat.isFile() || stat.nlink !== SINGLE_LINK || stat.size > JOURNAL_LIMIT) {
        throw new OperationError(message("workspaceJournalUnreadable"));
    }
    const value = parseJournal(fs.readFileSync(file, "utf8"));
    if (value?.version !== 1 || typeof value.file !== "string" || !PDF_NAME.test(value.file) ||
        !absolute(value.intended) || !Number.isSafeInteger(value.pages) || value.pages < 1 ||
        !(value.claim === null || absolute(value.claim)) ||
        (value.published !== undefined && !absolute(value.published)) ||
        !Array.isArray(value.staging) || !value.staging.every(validStaging)) {
        throw new OperationError(message("workspaceJournalUnreadable"));
    }
    return value;
}

function writeNew(file, text) {
    const fd = fs.openSync(file, "wx", PRIVATE_FILE_MODE);
    try { fs.writeFileSync(fd, text, "utf8"); fs.fsyncSync(fd); }
    finally { fs.closeSync(fd); }
}

function updateJournal(directory, change) {
    if (!directory) { throw new OperationError(message("workspaceOwnershipUnknown")); }
    const record = readJournal(directory);
    if (!record) { throw new OperationError(message("workspaceJournalUnreadable")); }
    const next = JSON.stringify(change(record));
    const file = `${directory}/${WORKSPACE_RETENTION}`;
    const pending = `${file}.${randomUUID()}`;
    writeNew(pending, next);
    try { fs.renameSync(pending, file); }
    finally { fs.rmSync(pending, { force: true }); }
}

function rememberStaging(record, area) {
    const other = record.staging.filter((entry) => entry.directory !== area.directory);
    return { ...record, staging: [...other, { directory: area.directory, owned: area.owned, fileIdentity: area.fileIdentity }] };
}

function forgetStaging(record, area) {
    return { ...record, staging: record.staging.filter(({ directory }) => directory !== area.directory) };
}

module.exports = { readJournal, writeNew, updateJournal, rememberStaging, forgetStaging };
