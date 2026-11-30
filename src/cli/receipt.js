"use strict";
const { formatDuration } = require("../core/formatting.js");
const { nativeWindowsPath } = require("./paths.js");
const { platform } = require("node:process");

const PATH_FIELDS = new Set(["source", "path", "folder", "output", "recovery"]);
const displayPath = platform === "win32" ? nativeWindowsPath : (path) => path;

function pick(record, fields) {
    return Object.fromEntries(fields.filter((field) => Object.hasOwn(record, field)).map((field) => [field, record[field]]));
}

function issue(entry) {
    return pick(entry, ["code", "stage", "params", "message", "source", "field", "diagnostic"]);
}

function document(entry) {
    return { ...pick(entry, ["state", "sources", "pages", "output", "recovery", "fatal", "diagnostics"]), issues: entry.issues.map(issue) };
}

function receiptText(outcome, renderPath = displayPath) {
    const receipt = {
        state: outcome.state,
        documents: outcome.documents.map(document),
        rejected: outcome.rejected.map((entry) => pick(entry, ["path", "name", "reason", "code", "stage", "diagnostic"])),
        issues: outcome.issues.map(issue),
        diagnostics: outcome.diagnostics,
        ...(outcome.elapsedMs === undefined ? {} : { elapsed: formatDuration(outcome.elapsedMs) })
    };
    return `${JSON.stringify(receipt, (key, value) => {
        if (key === "stack") { return undefined; }
        if (key === "sources" && Array.isArray(value)) { return value.map(renderPath); }
        if (PATH_FIELDS.has(key) && typeof value === "string") { return renderPath(value); }
        return value;
    })}\n`;
}
module.exports = { displayPath, receiptText };
