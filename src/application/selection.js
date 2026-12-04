"use strict";

const { compareText } = require("../core/ordering.js");
const { selectionRefusal, DUPLICATE_KIND } = require("../core/selection-policy.js");

function previousFolder(folders, identity, path) {
    const previous = folders.get(identity);
    if (previous === undefined) { folders.set(identity, path); }
    return previous;
}

function ancestorsFirst(roots, inspected, folders) {
    const byPath = new Map(roots.map((root) => [root.path, root]));
    const seen = new Set();
    const ordered = [];
    function visit(root) {
        if (seen.has(root)) { return; }
        seen.add(root);
        const { ancestors } = inspected.get(root.path);
        if (ancestors) {
            for (const { identity, version } of ancestors) {
                const ancestor = byPath.get(folders.get(identity));
                if (ancestor && ancestor.version === version) { visit(ancestor); }
            }
        }
        ordered.push(root);
    }
    for (const root of roots) { visit(root); }
    return ordered;
}

async function selectedItems(tree, items, { rejected, order, duplicates }) {
    const inspected = new Map();
    const roots = [];
    const folders = new Map();
    for (const { path, refusal } of items) {
        if (refusal) { rejected.push(refusal); }
        else {
            const absolute = tree.standardize(path);
            if (!inspected.has(absolute)) { inspected.set(absolute, await tree.inspect(absolute, order !== "given")); }
            const { kind, identity, version } = inspected.get(absolute);
            if (path.endsWith("/") && !["directory", "package"].includes(kind)) {
                rejected.push(selectionRefusal(path, "not-a-folder", path));
            } else {
                const admitted = kind === "directory" && identity && order !== "given" ? previousFolder(folders, identity, absolute) : undefined;
                if (admitted === undefined) { roots.push({ path: absolute, kind, identity, version }); }
                else { duplicates.push({ path: absolute, admitted, kind: DUPLICATE_KIND.folder }); }
            }
        }
    }
    if (order === "given") { return roots; }
    // Ordinal paths order unrelated roots. Native directory observations order ancestors.
    roots.sort((left, right) => {
        const folderFirst = Number(right.kind === "directory") - Number(left.kind === "directory");
        return folderFirst || compareText(left.path, right.path);
    });
    return ancestorsFirst(roots, inspected, folders);
}

module.exports = { selectedItems };
