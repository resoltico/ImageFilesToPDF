"use strict";

const { platform } = require("node:process");
const { nativeWindowsPath } = require("./paths.js");
const { RESULT_VERSION } = require("./schemas.js");

const PATH_FIELDS = new Set(["source", "path", "folder", "output", "recovery", "intended", "admitted"]);
const PATH_LISTS = new Set(["sources", "skipped"]);
const displayPath = platform === "win32" ? nativeWindowsPath : (path) => path;

function resultText(operation, outcome, renderPath = displayPath) {
    const { state, issues, diagnostics, rejected, documents, elapsedMs, plan } = outcome;
    const payload = operation === "plan"
        ? { plan: plan ?? null }
        : { rejected, documents, ...(elapsedMs === undefined ? {} : { elapsedMs }) };
    const result = { schemaVersion: RESULT_VERSION, operation, state, ...payload, issues, diagnostics };
    return `${JSON.stringify(result, (key, item) => {
        if (key === "stack") { return undefined; }
        if (PATH_LISTS.has(key) && Array.isArray(item)) { return item.map(renderPath); }
        if (PATH_FIELDS.has(key) && typeof item === "string") { return renderPath(item); }
        return item;
    })}\n`;
}

module.exports = { displayPath, resultText };
