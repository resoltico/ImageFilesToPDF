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

function targetLine({ kind, path, occupancy }, renderPath, locale) {
    const occupancyText = { occupied: "planTargetOccupied", unknown: "planTargetUnchecked" }[occupancy];
    return [message(LABEL[kind], { path }, renderPath, locale),
        occupancyText ? message(occupancyText, {}, renderPath, locale) : "",
        kind === TARGET_KIND.file ? "" : message("planGeneratedNameHint", {}, renderPath, locale)
    ].filter(Boolean).join("\n");
}

module.exports = { TARGET_KIND, TARGET_OCCUPANCY, targetKindFor, targetLine };
