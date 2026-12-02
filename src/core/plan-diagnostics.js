"use strict";

const { issueMessage, message } = require("./messages.js");

const WORDING = Object.freeze({
    "provisional-output-occupied": "provisionalOutputOccupied",
    "provisional-occupancy-unavailable": "provisionalOccupancyUnavailable"
});

function provisionalOccupancy(path, occupied) {
    const code = occupied ? "provisional-output-occupied" : "provisional-occupancy-unavailable";
    return issueMessage(code, "planning", WORDING[code], { path });
}

function planDiagnosticLines(diagnostics, renderPath) {
    return diagnostics?.filter(({ code }) => Object.hasOwn(WORDING, code))
        .map(({ code, params }) => message(WORDING[code], params, renderPath)) ?? [];
}

module.exports = { provisionalOccupancy, planDiagnosticLines };
