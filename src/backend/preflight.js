"use strict";

const { FAIL_ON_DAMAGE } = require("./commands.js");

const { MINIMUM_PDFCPU_VERSION } = require("../core/setup.js");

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

/* Stable releases only; an unrecognized or prerelease version fails closed. */
function isPdfcpuUsable(probeOutput) {
    const match = /^version: v?(?<version>\d+\.\d+\.\d+)[ \t]*$/mu.exec(String(probeOutput));

    if (!match) {
        return false;
    }

    const actual = match.groups.version.split(".").map(Number);
    const minimum = MINIMUM_PDFCPU_VERSION.split(".").map(Number);

    for (const [index, part] of minimum.entries()) {
        if (actual[index] > part) { return true; }
        if (actual[index] < part) { return false; }
    }

    return true;
}

module.exports = {
    buildVipsProbeArgv,
    buildVipsheaderProbeArgv,
    VIPSHEADER_PROBE_IMAGE,
    isVipsheaderUsable,
    buildPdfcpuProbeArgv,
    isPdfcpuUsable
};
