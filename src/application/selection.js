"use strict";

const { compareText } = require("../core/ordering.js");
const { selectionRefusal } = require("../core/selection-policy.js");

async function selectedItems(tree, items, rejected, order) {
    const inspected = new Map();
    const roots = [];
    for (const { path, refusal } of items) {
        if (refusal) { rejected.push(refusal); }
        else {
            const absolute = tree.standardize(path);
            if (!inspected.has(absolute)) { inspected.set(absolute, await tree.inspect(absolute)); }
            const { kind, identity, version } = inspected.get(absolute);
            if (path.endsWith("/") && !["directory", "package"].includes(kind)) {
                rejected.push(selectionRefusal(path, "not-a-folder", path));
            } else { roots.push({ path: absolute, kind, identity, version }); }
        }
    }
    if (order === "given") { return roots; }
    // A selected ancestor owns its descendants for automatic placement.
    return roots.sort((left, right) => {
        const folderFirst = Number(right.kind === "directory") - Number(left.kind === "directory");
        return folderFirst || compareText(left.path, right.path);
    });
}

module.exports = { selectedItems };
