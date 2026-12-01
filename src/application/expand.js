"use strict";

const { isSupportedImage } = require("../core/formats.js");
const { compareText } = require("../core/ordering.js");
const { basename } = require("../core/paths.js");

function consider(path, entry, outcome) {
    if (entry.kind === "other") { outcome.problems.push({ path, code: "special-file" }); }
    else if (["missing", "unreadable", "unexaminable"].includes(entry.kind) || (entry.kind === "file" && !entry.identity)) {
        outcome.problems.push({ path, code: entry.kind === "unreadable" ? "unreadable" : "unexaminable" });
    } else if (entry.kind === "file" && isSupportedImage(path)) { outcome.found.push({ path, identity: entry.identity }); }
    else { outcome.skipped.push(path); }
}

async function walk(tree, folder, outcome, recursive) {
    const names = await tree.entries(folder);
    if (!names) { outcome.problems.push({ path: folder, code: "unreadable" }); return false; }
    for (const name of [...names].sort(compareText)) {
        const path = tree.standardize(`${folder}/${name}`);
        if (basename(path).startsWith(".")) { outcome.skipped.push(path); }
        else {
            const entry = await tree.inspect(path);
            if (entry.hidden || (entry.kind === "directory" && !recursive)) { outcome.skipped.push(path); }
            else if (entry.kind === "directory") { await walk(tree, path, outcome, recursive); }
            else { consider(path, entry, outcome); }
        }
    }
    return true;
}

async function imagesInFolder(tree, folder, recursive) {
    const outcome = { found: [], problems: [], skipped: [] };
    if (!await walk(tree, folder, outcome, recursive)) { return { ...outcome, problems: [], code: "unreadable" }; }
    return { ...outcome, code: outcome.found.length === 0 && outcome.problems.length === 0 ? "empty-folder" : "" };
}

module.exports = { imagesInFolder };
