"use strict";
const { message } = require("../core/messages.js");
const { registerArtifact } = require("../core/artifacts.js");
const { removeOwned, requireReleasedResources } = require("./owned-cleanup.js");

async function mergeParts(job, output, inputs) {
    await job.conversion.merge(output, inputs);
    for (const input of inputs) {
        removeOwned(job, input);
        requireReleasedResources(job);
        job.artifacts.delete(input);
    }
}

async function mergeLevel(job, prefix, groups) {
    const merged = [];
    for (const [index, group] of groups.entries()) {
        if (group.length === 1) { merged.push(group[0]); }
        else {
            const path = `${prefix}-${index}.pdf`;
            registerArtifact(job.artifacts, path);
            await mergeParts(job, path, group);
            merged.push(path);
        }
    }
    return merged;
}

/** Bounded merge levels avoid rewriting the entire growing document for each append. */
async function assemblePdf(job, staged) {
    let parts = job.parts.get(staged);
    for (let level = 0; parts.length > 1; level += 1) {
        job.progress.phase("progressAssemblingPdf");
        const prefix = `${staged}.merge-${level}`;
        const groups = job.conversion.mergeGroups(`${prefix}-${parts.length}.pdf`, parts);
        if (groups.length === 1) {
            await mergeParts(job, staged, parts);
            parts = [staged];
        } else {
            if (groups.length >= parts.length) { throw new Error(message("pdfMergeNotReduced")); }
            parts = await mergeLevel(job, prefix, groups);
        }
    }
    const candidate = job.artifacts.get(parts[0]);
    if (candidate?.state !== "building") { throw new Error(message("pdfPagesMissing")); }
    job.parts.delete(staged);
    if (candidate.path !== staged) { job.artifacts.delete(staged); }
    return candidate;
}
module.exports = { assemblePdf };
