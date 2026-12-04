"use strict";

const { parseArgs } = require("node:util");

const COMPLETION_PREFIX = "Native CLI completed: ";

function nativeCliCases({ caseSet = "full", secondVolume, cardVolume, hevcUnavailable } = {}) {
    switch (caseSet) {
    case "windows-arguments": return ["windows-arguments"];
    case "cross-volume": return [cardVolume ?? "cross-volume"];
    case "full":
        return ["exact-destination", "setup", "damage", "formats", ...(hevcUnavailable ? ["hevc-refusal"] : []),
            "png-counts", "selection", "publication-races", "transport", ...(secondVolume ? ["cross-volume"] : [])];
    default: throw new Error(`Unknown native CLI case set: ${caseSet}.`);
    }
}

function nativeCliInvocation(args) {
    const { values } = parseArgs({ args, options: {
        "case-set": { type: "string", default: "full" },
        "second-volume": { type: "string" },
        "card-volume": { type: "string" },
        "hevc-unavailable": { type: "boolean" }
    } });
    const { "case-set": caseSet, "second-volume": secondVolume, "card-volume": cardVolume, "hevc-unavailable": hevcUnavailable } = values;
    if (caseSet === "cross-volume" && !secondVolume) { throw new Error("A distinct target device is required."); }
    if ((caseSet === "windows-arguments" && secondVolume) || (caseSet !== "full" && hevcUnavailable)) {
        throw new Error("The selected native CLI case set does not use those options.");
    }
    if (cardVolume !== undefined && (caseSet !== "cross-volume" || !["FAT32", "exFAT"].includes(cardVolume))) {
        throw new Error("A card filesystem requires the cross-volume case set.");
    }
    return { caseSet, secondVolume, cardVolume, hevcUnavailable };
}

module.exports = { COMPLETION_PREFIX, nativeCliCases, nativeCliInvocation };
