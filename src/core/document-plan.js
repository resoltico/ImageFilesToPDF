"use strict";
const { PDF_MODE } = require("./settings.js");
const { outputNameForCombined, outputNameForSeparate, sourceExtension } = require("./naming.js");
const { AUTOMATIC_DESTINATION } = require("./conversion-request.js");

function documentSources(mode, sources) {
    if (sources.length === 0) { return []; }
    return mode === PDF_MODE.separate ? sources.map((source) => [source]) : [sources];
}

function documentPreview(mode, sources) {
    const groups = documentSources(mode, sources);
    return {
        documents: groups.length,
        pages: sources.length,
        folders: [...new Set(groups.map(([source]) => source.folder))]
    };
}

/** Name groups are filesystem equivalence classes, supplied by the host. */
function documentPlan(settings, sources, timestamp, { nameGroups, separateName = outputNameForSeparate, destination = AUTOMATIC_DESTINATION } = {}) {
    const groups = documentSources(settings.mode, sources);
    if (groups.length === 0) { return []; }
    if (destination.kind === "file") { return [{ sources: groups[0], destination: destination.path }]; }
    if (settings.mode !== PDF_MODE.separate) {
        const name = sources.length === 1 ? separateName(sources[0]) : outputNameForCombined(timestamp);
        return [{ sources: groups[0], destination: groups[0][0].folder + name }];
    }
    if (!Array.isArray(nameGroups) || nameGroups.length !== sources.length ||
        Array.from(nameGroups).some((group) => !Number.isSafeInteger(group) || group < 0)) {
        throw new TypeError("Destination name groups must identify every source.");
    }
    const extensions = new Map();
    for (const [index, source] of sources.entries()) {
        const group = nameGroups[index];
        if (!extensions.has(group)) { extensions.set(group, new Set()); }
        extensions.get(group).add(sourceExtension(source.originalName));
    }
    return groups.map((group, index) => {
        const [source] = group;
        const folder = destination.kind === "directory" ? `${destination.path.replace(/\/+$/u, "")}/` : source.folder;
        return { sources: group, destination: folder + separateName(source, extensions.get(nameGroups[index]).size > 1) };
    });
}
module.exports = { documentPlan, documentPreview };
