"use strict";

const { platform } = require("node:process");
const { nativeWindowsPath } = require("./paths.js");
const { VERSION } = require("../core/product.js");
const { RESULT_VERSION } = require("./schemas.js");

const PATH_FIELDS = new Set(["source", "path", "folder", "output", "recovery", "intended", "admitted"]);
const PATH_LISTS = new Set(["sources"]);
const displayPath = platform === "win32" ? nativeWindowsPath : (path) => path;

function resultEnvelope(operation, outcome) {
    const { state, issues, diagnostics, rejected, duplicates = [], skipped = [], documents, elapsedMs, plan, settings } = outcome;
    const payload = operation === "plan"
        ? { plan: plan ?? null }
        : { settings: settings ?? null, documents, ...(elapsedMs === undefined ? {} : { elapsedMs }) };
    return { schemaVersion: RESULT_VERSION, toolVersion: VERSION, operation, state, duplicates, skipped, rejected, ...payload, issues, diagnostics };
}

function resultText(operation, outcome, renderPath = displayPath) {
    const result = resultEnvelope(operation, outcome);
    return `${JSON.stringify(result, (key, item) => {
        if (key === "stack") { return undefined; }
        if (PATH_LISTS.has(key) && Array.isArray(item)) { return item.map(renderPath); }
        if (PATH_FIELDS.has(key) && typeof item === "string") { return renderPath(item); }
        return item;
    })}\n`;
}

module.exports = { displayPath, resultText, resultEnvelope };
