"use strict";

const { platform, versions } = require("node:process");
const { nativeWindowsPath } = require("./paths.js");
const { pageSettings } = require("../core/conversion-request.js");
const { VERSION } = require("../core/product.js");
const { RESULT_VERSION, RESULT_CONTRACT } = require("./schemas.js");
const { renderDiagnostic } = require("../core/messages.js");
const { displayPath: visiblePath } = require("../core/display-path.js");

const PATH_FIELDS = new Set(["source", "path", "folder", "output", "recovery", "admitted", "possibleCopy"]);
const PATH_LISTS = new Set(["sources"]);
const displayPath = platform === "win32" ? nativeWindowsPath : (path) => path;

function resultEnvelope(operation, outcome) {
    const { state, issues, diagnostics, rejected, duplicates = [], skipped = [], documents, elapsedMs, plan, settings, destination } = outcome;
    let payload = {};
    if (operation === "plan") { payload = { plan: plan ? { ...plan, settings: pageSettings(plan.settings) } : null }; }
    if (operation === "convert") {
        payload = { settings: settings ? pageSettings(settings) : null, destination: destination ?? null,
            documents, ...(elapsedMs === undefined ? {} : { elapsedMs }) };
    }
    const provenance = { build: globalThis.iftpWireIdentity ?? "source", node: versions.node, tools: outcome.toolObservations ?? [] };
    return { schemaVersion: RESULT_VERSION, contract: RESULT_CONTRACT, toolVersion: VERSION, operation, state, provenance,
        duplicates, skipped, rejected, ...payload, issues, diagnostics };
}

function resultText(operation, outcome, renderPath) {
    const result = resultEnvelope(operation, outcome);
    return `${JSON.stringify(result, (key, item) => {
        if (["stack", "messageId", "messageParams"].includes(key)) { return undefined; }
        if (PATH_LISTS.has(key) && Array.isArray(item)) { return item.map(renderPath); }
        if (PATH_FIELDS.has(key) && typeof item === "string") { return renderPath(item); }
        if (item?.messageId) {
            const text = renderDiagnostic(item, (path) => visiblePath(renderPath(path)));
            return { ...item, [Object.hasOwn(item, "reason") ? "reason" : "message"]: text };
        }
        return item;
    })}\n`;
}

module.exports = { displayPath, resultText };
