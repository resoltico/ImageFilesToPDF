"use strict";

const { isSupportedImage } = require("../core/formats.js");
const { compareText } = require("../core/ordering.js");
const { basename } = require("../core/paths.js");

function classify(path, entry, recursive) {
    if (entry.hidden === true) { return { skip: "hidden" }; }
    switch (entry.kind) {
    case "directory": return recursive ? { descend: true } : { skip: "recursion-disabled" };
    case "link": return { skip: "link" };
    case "package": return { skip: "package" };
    case "other": return { refusal: "special-file" };
    case "unreadable": return { refusal: "unreadable" };
    case "file":
        if (entry.identity) { return isSupportedImage(path) ? null : { skip: "unsupported-format" }; }
        return { refusal: "unexaminable" };
    default: return { refusal: "unexaminable" };
    }
}

const FOLDER_REFUSALS = Object.freeze({ changed: "folder-changed", "too-large": "folder-too-large", "in-use": "in-use" });

function recordFolder(folder, kind, record) {
    if (kind === "hidden") { record(folder, { skip: "hidden" }); }
    else { record(folder, { refusal: FOLDER_REFUSALS[kind] ?? "unreadable" }); }
}

async function readFolder(tree, folder, { recursive, record, descend }, explicit) {
    const listing = await tree.entries(folder.path, folder, explicit);
    if (!listing.names) { return listing; }
    const before = await listing.validate();
    if (before) { return before; }
    for (const name of listing.unrepresentable ?? []) { record(folder.path, { refusal: "unrepresentable-name", name }); }
    for (const { name, problem } of listing.refusedNames ?? []) {
        record(`${folder.path.replace(/\/+$/u, "")}/${name}`, { refusal: problem, name });
    }
    for (const name of [...listing.names].sort(compareText)) {
        const path = tree.standardize(`${folder.path}/${name}`);
        const entry = await listing.inspect(name);
        if (entry.folder) { return { kind: entry.folder, path: entry.path }; }
        if (entry.kind === "changed") { record(path, { refusal: "unexaminable" }); }
        else if (basename(path).startsWith(".")) { record(path, { skip: "hidden" }); }
        else {
            const decision = classify(path, entry, recursive);
            if (decision?.descend) {
                const problem = await descend({ ...entry, path, parent: folder }, false);
                if (problem) { return problem; }
            } else { record(path, decision, entry); }
        }
    }
    return listing.validate();
}

async function imagesInFolder(tree, root, recursive, { skip, refuse }) {
    const found = [];
    let problems = false;
    const record = (path, decision, entry) => {
        if (!decision) { found.push({ path, identity: entry.identity, version: entry.version }); }
        else if (decision.skip) { skip(path, decision.skip); }
        else { problems = true; refuse(path, decision.refusal, decision.name); }
    };
    async function descend(folder, explicit) {
        const firstCandidate = found.length;
        const problem = await readFolder(tree, folder, { recursive, record, descend }, explicit);
        if (!problem) { return null; }
        // Traversal is serial, so only this branch could append after this index.
        found.splice(firstCandidate);
        if (problem.path && problem.path !== folder.path) { return problem; }
        recordFolder(folder.path, problem.kind, record);
        return null;
    }
    await descend(root, true);
    if (found.length === 0 && !problems) { refuse(root.path, "empty-folder"); }
    return found;
}

module.exports = { imagesInFolder };
