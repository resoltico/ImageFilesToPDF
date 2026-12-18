"use strict";
const { normalizeInvocationInput } = require("./invocation-syntax.js");

function finderSelection() { return Application("Finder").selection(); }

// Shortcuts passes JXA Paths, path strings, and one plain record of parameters.
function isParametersRecord(item) {
    return typeof item === "object" && String(item) === "[object Object]";
}

// Resolve native references before handing the selection to another process.
function rawItem(item) {
    try { return String(item.url()); }
    catch { return String(item); }
}

function snapshotSelection(input) {
    const selected = normalizeInvocationInput(input).filter((item) => !isParametersRecord(item));
    return (selected.length > 0 ? selected : finderSelection()).map(rawItem);
}
module.exports = { snapshotSelection };
