"use strict";

const { message } = require("./messages.js");
const { dirname } = require("./paths.js");

const TARGET_KIND = Object.freeze({
    file: "exact-file", directory: "exact-directory", automatic: "automatic"
});
const TARGET_OCCUPANCY = Object.freeze({
    available: "available", occupied: "occupied", unknown: "unknown"
});
const CLAIM_HINTS = Object.freeze(["exclusive-create-expected", "unknown"]);
const TARGET_BY_DESTINATION = Object.freeze({
    file: TARGET_KIND.file, directory: TARGET_KIND.directory, "beside-sources": TARGET_KIND.automatic
});

const LABEL = Object.freeze({
    [TARGET_KIND.file]: "planExactFile",
    [TARGET_KIND.directory]: "planExactDirectory",
    [TARGET_KIND.automatic]: "planAutomatic"
});

function targetKindFor(destinationKind) { return TARGET_BY_DESTINATION[destinationKind]; }

function targetLine({ kind, path, occupancy }, renderPath, locale) {
    const occupancyText = { occupied: "planTargetOccupied", unknown: "planTargetUnchecked" }[occupancy];
    return [message(LABEL[kind], { path }, renderPath, locale),
        occupancyText ? message(occupancyText, {}, renderPath, locale) : ""
    ].filter(Boolean).join("\n");
}

function destinationNotes(documents, renderPath, locale) {
    const folders = new Map();
    for (const { target } of documents) {
        const folder = dirname(target.path);
        const notes = folders.get(folder) ?? {};
        notes.generated ||= target.kind !== TARGET_KIND.file;
        notes.exclusive ||= target.claimHint === "exclusive-create-expected";
        folders.set(folder, notes);
    }
    return [...folders].flatMap(([folder, notes]) => [
        notes.generated ? message("planGeneratedNameHint", { path: folder }, renderPath, locale) : "",
        notes.exclusive ? message("planExclusiveCreateExpected", { path: folder }, renderPath, locale) : ""
    ]).filter(Boolean);
}

module.exports = { TARGET_KIND, TARGET_OCCUPANCY, CLAIM_HINTS, targetKindFor, targetLine, destinationNotes };
