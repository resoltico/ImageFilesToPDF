"use strict";

const assert = require("node:assert/strict");
const { makeJob } = require("./fake-job.cjs");
const { createProgress } = require("./fake-progress.cjs");
const { createConversionFixture } = require("./fake-conversion.cjs");
const { treeOf } = require("./fake-tree.cjs");

const settings = { imageMetadata: "preserve", paperSize: "A4", orientation: "Portrait", mode: "combined",
    resolutionLimit: 72, quality: 85, background: "#FFFFFF" };

function fixture(options = {}) {
    const app = createConversionFixture({ files: ["/source.png"], ...options });
    const caps = { storage: app.storage, destinationNames: app.destinationNames, tree: treeOf({}),
        sources: app.sources, publication: app.publication };
    return { app, caps };
}

function workflowOptions(app, { interaction, capabilities, progress = createProgress([]), ...extra }) {
    const scripted = { acceptSettings: () => undefined, ...interaction };
    if (scripted.settings) {
        const { settings: reply } = scripted;
        let drafts = 0;
        scripted.settings = (...args) => {
            drafts += 1;
            assert.ok(drafts <= 10, "The synthetic interaction unexpectedly kept requesting settings.");
            return reply.apply(scripted, args);
        };
    }
    return { interaction: scripted, progress, capabilities: () => capabilities,
        operations: app.operations, conversion: () => makeJob(app).conversion,
        reclaim: () => [], now: () => new Date(), duration: () => 0, close: () => undefined, ...extra };
}

function exactFixture(options = {}) {
    const { app, caps } = fixture({ files: ["/page2.png", "/page10.png"] });
    const names = {
        directoryIdentity: () => "directory",
        inspectParent: () => "directory",
        occupied: () => false,
        groups: (sources) => sources.map((unused, index) => index),
        distinct: (folder, id, targets) => targets,
        ...options
    };
    return { app, caps: { ...caps, destinationNames: names }, operations: { ...app.operations, resolvePath: (value) => value } };
}

module.exports = { settings, fixture, exactFixture, workflowOptions };
