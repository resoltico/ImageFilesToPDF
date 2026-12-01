"use strict";

const { message } = require("../core/messages.js");
const { selectionReason, selectionRefusal } = require("../core/selection-policy.js");
const { basename, dirname } = require("../core/paths.js");
const { sortImageRecords } = require("../core/ordering.js");
const { imagesInFolder } = require("./expand.js");
const { selectedItems } = require("./selection.js");

function record(path, folder, identity) {
    return { path, originalName: basename(path), folder, identity };
}

async function admitFolder(tree, path, outcome, recursive) {
    const found = await imagesInFolder(tree, path, recursive);
    outcome.skipped.push(...found.skipped);
    for (const problem of found.problems) { outcome.rejected.push(selectionRefusal(problem.path, problem.code)); }
    if (found.code) { outcome.rejected.push(selectionRefusal(path, found.code)); }
    const folder = path.endsWith("/") ? path : `${path}/`;
    for (const image of found.found) { outcome.images.push(record(image.path, folder, image.identity)); }
}

async function reasonFor(app, root) {
    if (root.kind === "file" && !root.identity) { return "unexaminable"; }
    const kind = root.kind === "file" ? await app.fileKind(root.path) : root.kind;
    return selectionReason(kind, root.path, kind === "file");
}

async function admit(app, tree, root, outcome) {
    const { path, kind, identity } = root;
    if (kind === "directory") {
        if (outcome.order === "given") { outcome.rejected.push(selectionRefusal(path, "given-order-folder")); }
        else { await admitFolder(tree, path, outcome, outcome.recursive); }
    } else {
        const code = await reasonFor(app, root);
        if (code) { outcome.rejected.push(selectionRefusal(path, code)); }
        else { outcome.images.push(record(path, dirname(path), identity)); }
    }
}

/** Collect candidates with their provenance. Content inspection decides which identities qualify. */
async function collectImageFiles(app, inputItems, tree, { order, recursive } = {}) {
    if (!tree) { throw new Error(message("filesystemCapabilitiesMissing")); }
    const outcome = { order, recursive, images: [], rejected: [], skipped: [], duplicates: [] };
    const roots = await selectedItems(tree, inputItems, outcome.rejected, order);
    const seenFolders = new Set();
    for (const root of roots) {
        if (seenFolders.has(root.path)) {
            outcome.duplicates.push({ path: root.path, admitted: root.path });
        } else {
            await admit(app, tree, root, outcome);
            if (root.kind === "directory" && order !== "given") { seenFolders.add(root.path); }
        }
    }
    const { images, rejected, skipped, duplicates } = outcome;
    return { images, rejected, duplicates, skipped: [...new Set(skipped)], selectedFolders: seenFolders.size };
}

function uniqueImages(selection, order) {
    const identities = new Map();
    const duplicates = [...selection.duplicates];
    for (const image of selection.images) {
        const id = image.admission.identity;
        if (identities.has(id)) { duplicates.push({ path: image.path, admitted: identities.get(id).path }); }
        else { identities.set(id, image); }
    }
    const unique = [...identities.values()];
    return { ...selection, duplicates, images: order === "given" ? unique : sortImageRecords(unique) };
}

module.exports = { collectImageFiles, uniqueImages };
