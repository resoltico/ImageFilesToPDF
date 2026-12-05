"use strict";

const { FAIL_ON_DAMAGE } = require("./commands.js");

const { MINIMUM_PDFCPU_VERSION, MINIMUM_VIPS_VERSION } = require("../core/setup.js");

const PROBE_WIDTH = "10";
const VIPSHEADER_PROBE_IMAGE = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGNQDu8EAAGkAQTwPW3IAAAAAElFTkSuQmCC";

function buildVipsProbeArgv(vipsPath, { input, output }) {
    return [vipsPath, "thumbnail", input, output, PROBE_WIDTH, "--size=down", "--export-profile", "srgb", FAIL_ON_DAMAGE];
}

function buildVipsheaderProbeArgv(vipsheaderPath, input) {
    return [vipsheaderPath, "-f", "width", input];
}

function isVipsheaderUsable(probeOutput) { return String(probeOutput).trim() === "1"; }

function buildPdfcpuProbeArgv(pdfcpuPath) {
    return [pdfcpuPath, "version"];
}

function meetsMinimum(match, floor) {
    if (!match) {
        return false;
    }

    const actual = match.groups.version.split(".").map(Number);
    const minimum = floor.split(".").map(Number);

    for (const [index, part] of minimum.entries()) {
        if (actual[index] > part) { return true; }
        if (actual[index] < part) { return false; }
    }

    return true;
}

/* Stable pdfcpu releases only; an unrecognized or prerelease version fails closed. */
function isPdfcpuUsable(probeOutput) {
    return meetsMinimum(/^version: v?(?<version>\d+\.\d+\.\d+)[ \t]*$/mu.exec(String(probeOutput)), MINIMUM_PDFCPU_VERSION);
}

function isVipsVersionUsable(probeOutput) {
    return meetsMinimum(/^vips-(?<version>\d+\.\d+\.\d+)(?:-|$)/u.exec(String(probeOutput).trim()), MINIMUM_VIPS_VERSION);
}

module.exports = {
    buildVipsProbeArgv,
    buildVipsheaderProbeArgv,
    VIPSHEADER_PROBE_IMAGE,
    isVipsheaderUsable,
    isVipsVersionUsable,
    buildPdfcpuProbeArgv,
    isPdfcpuUsable
};
