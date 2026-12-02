"use strict";

const { collectImageFiles: collect, admittedImages } = require("../../../src/application/admission.js");
const { classifyInput } = require("../../../src/core/input-items.js");
const { selectionRefusal } = require("../../../src/core/selection-policy.js");
const { treeOf } = require("./fake-tree.cjs");

function resolve(value) {
    const item = classifyInput(String(value));
    return item.path ? { path: item.path } : { refusal: selectionRefusal("", item.kind, value) };
}

async function collectImageFiles({ unavailable = [] }, items, tree = treeOf({})) {
    const ports = { fileKind: (path) => unavailable.includes(path) ? "unavailable" : "file" };
    const candidates = await collect(ports, items.map(resolve), tree, { order: "natural", recursive: true });
    const withFacts = candidates.images.map(({ identity, ...entry }) => ({ ...entry, admission: { identity } }));
    const admitted = admittedImages(candidates, "natural");
    withFacts.forEach(admitted.add);
    const result = admitted.finish();
    return { images: result.images.map(({ path, originalName, folder }) => ({ path, originalName, folder })),
        selectedFolders: result.selectedFolders, rejected: result.rejected };
}

module.exports = { collectImageFiles };
