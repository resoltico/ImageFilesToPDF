"use strict";

const { message } = require("../core/messages.js");
const { selectionReason, selectionRefusal, selectionEvidence, DUPLICATE_KIND } = require("../core/selection-policy.js");
const { basename, dirname } = require("../core/paths.js");
const { sortImageRecords } = require("../core/ordering.js");
const { imagesInFolder } = require("./expand.js");
const { selectedItems } = require("./selection.js");

function record(path, folder, { identity, version }) {
    return { path, originalName: basename(path), folder, identity, version };
}

async function admitFolder(tree, root, outcome, recursive) {
    const { path } = root;
    const found = await imagesInFolder(tree, root, recursive, outcome);
    const folder = path.endsWith("/") ? path : `${path}/`;
    for (const image of found) { outcome.images.push(record(image.path, folder, image)); }
}

async function reasonFor(app, root) {
    if (root.kind === "file" && !root.identity) { return "unexaminable"; }
    const kind = root.kind === "file" ? await app.fileKind(root.path) : root.kind;
    return selectionReason(kind, root.path, kind === "file");
}

async function admit(app, tree, root, outcome) {
    const { path, kind } = root;
    if (kind === "directory") {
        if (outcome.order === "given") { outcome.rejected.push(selectionRefusal(path, "given-order-folder")); }
        else { await admitFolder(tree, root, outcome, outcome.recursive); }
    } else {
        const code = await reasonFor(app, root);
        if (code) { outcome.rejected.push(selectionRefusal(path, code)); }
        else { outcome.images.push(record(path, dirname(path), root)); }
    }
}

/** Collect candidates with their provenance. Content inspection decides which identities qualify. */
async function collectImageFiles(app, inputItems, tree, { order, recursive, evidence = selectionEvidence() } = {}) {
    if (!tree) { throw new Error(message("filesystemCapabilitiesMissing")); }
    const seenSkips = new Set();
    const outcome = {
        ...evidence, order, recursive, images: [],
        skip(path, code) {
            if (!seenSkips.has(path)) { seenSkips.add(path); evidence.skipped.push({ path, code }); }
        },
        refuse(path, code, name) { evidence.rejected.push(selectionRefusal(path, code, name)); }
    };
    const roots = await selectedItems(tree, inputItems, outcome.rejected, order);
    const seenFolders = new Set();
    for (const root of roots) {
        if (seenFolders.has(root.path)) {
            outcome.duplicates.push({ path: root.path, admitted: root.path, kind: DUPLICATE_KIND.folder });
        } else {
            await admit(app, tree, root, outcome);
            if (root.kind === "directory" && order !== "given") { seenFolders.add(root.path); }
        }
    }
    const { images, rejected, skipped, duplicates } = outcome;
    return { images, rejected, duplicates, skipped, selectedFolders: seenFolders.size };
}

function admittedImages(selection, order) {
    const identities = new Map();
    return {
        add(image) {
            const id = image.admission.identity;
            if (identities.has(id)) { selection.duplicates.push({ path: image.path, admitted: identities.get(id).path, kind: DUPLICATE_KIND.image }); }
            else { identities.set(id, image); }
        },
        finish() {
            const unique = [...identities.values()];
            return { ...selection, images: order === "given" ? unique : sortImageRecords(unique) };
        }
    };
}

module.exports = { collectImageFiles, admittedImages };
