"use strict";

const { message } = require("./messages.js");

const TARGET_KIND = Object.freeze({
    file: "exact-file", directory: "exact-directory", automatic: "automatic"
});
const TARGET_OCCUPANCY = Object.freeze({
    available: "available", occupied: "occupied", unknown: "unknown"
});
const TARGET_BY_DESTINATION = Object.freeze({
    file: TARGET_KIND.file, directory: TARGET_KIND.directory, "beside-sources": TARGET_KIND.automatic
});

const LABEL = Object.freeze({
    [TARGET_KIND.file]: "planExactFile",
    [TARGET_KIND.directory]: "planExactDirectory",
    [TARGET_KIND.automatic]: "planAutomatic"
});

function targetKindFor(destinationKind) { return TARGET_BY_DESTINATION[destinationKind]; }

function targetLine({ kind, path, occupancy }, renderPath) {
    const target = message(LABEL[kind], { path }, renderPath);
    if (occupancy === TARGET_OCCUPANCY.occupied) { return `${target} ${message("planTargetOccupied")}`; }
    if (occupancy === TARGET_OCCUPANCY.unknown) { return `${target} ${message("planTargetUnchecked")}`; }
    return target;
}

module.exports = { TARGET_KIND, TARGET_OCCUPANCY, targetKindFor, targetLine };
