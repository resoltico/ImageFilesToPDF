"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { standardize } = require("./paths.js");

const BIGINT = { bigint: true };
const NO_INODE = 0n;

function identity(stats) {
    return stats.ino > NO_INODE ? `${stats.dev}:${stats.ino}` : "";
}

function entryIdentity(stats) {
    const id = identity(stats);
    return id ? `${id}:${stats.birthtimeNs}` : "";
}

function identityOnDevice(recorded, device, allowMissingBirth = false) {
    if (!recorded || (!allowMissingBirth && recorded.endsWith(":0"))) { return undefined; }
    return `${device}${recorded.slice(recorded.indexOf(":"))}`;
}

function entryVersion(stats) {
    return [stats.mtimeNs, stats.ctimeNs, stats.birthtimeNs, stats.size].join(":");
}

function sameFile(left, right) { return left.identity === right.identity && left.version === right.version; }
function pathPrefixes(file) {
    const { root } = path.parse(file);
    let prefix = root.replace(/\\/gu, "/");
    return [prefix, ...file.slice(root.length).split("/").filter(Boolean).map((part) => {
        prefix = `${prefix.endsWith("/") ? prefix : `${prefix}/`}${part}`;
        return prefix;
    })];
}
function kindOf(stats) {
    if (stats.isSymbolicLink()) { return "link"; }
    if (stats.isDirectory()) { return "directory"; }
    return stats.isFile() ? "file" : "other";
}

function addAncestor(ancestors, stats) {
    const id = identity(stats);
    if (id) { ancestors.push({ identity: id, version: entryVersion(stats) }); }
}

function checkedPath(file, withAncestors) {
    const prefixes = pathPrefixes(standardize(file));
    const leaf = prefixes.pop();
    const ancestors = [];
    for (const part of prefixes) {
        const stats = fs.lstatSync(part, BIGINT);
        if (!stats.isDirectory()) { return { kind: stats.isSymbolicLink() ? "link" : "unexaminable" }; }
        if (withAncestors) { addAncestor(ancestors, stats); }
    }
    const stats = fs.lstatSync(leaf, BIGINT);
    return { stats, kind: kindOf(stats), prefixes, leaf, identity: identity(stats), version: entryVersion(stats), ancestors };
}

module.exports = { BIGINT, checkedPath, entryIdentity, entryVersion, identity, identityOnDevice, sameFile };
