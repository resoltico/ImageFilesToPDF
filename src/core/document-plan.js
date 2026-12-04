"use strict";
const { PDF_MODE } = require("./settings.js");
const { outputNameForCombined, outputNameForSeparate } = require("./naming.js");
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

function documentPlan(settings, sources, timestamp, { separateName = outputNameForSeparate, destination = AUTOMATIC_DESTINATION } = {}) {
    const groups = documentSources(settings.mode, sources);
    if (groups.length === 0) { return []; }
    if (destination.kind === "file") { return [{ sources: groups[0], destination: destination.path }]; }
    if (settings.mode !== PDF_MODE.separate) {
        const name = sources.length === 1 ? separateName(sources[0]) : outputNameForCombined(timestamp);
        return [{ sources: groups[0], destination: groups[0][0].folder + name }];
    }
    return groups.map((group) => {
        const [source] = group;
        const folder = destination.kind === "directory" ? `${destination.path.replace(/\/+$/u, "")}/` : source.folder;
        return { sources: group, destination: folder + separateName(source) };
    });
}
module.exports = { documentPlan, documentPreview };
