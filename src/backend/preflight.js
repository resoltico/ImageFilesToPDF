"use strict";

const { FAIL_ON_DAMAGE } = require("./commands.js");

const { MINIMUM_VIPS_VERSION } = require("../core/setup.js");
const { OperationError } = require("../core/errors.js");
const { inspectPng } = require("../core/png-count.js");

const PROBE_WIDTH = "10";
const VIPSHEADER_PROBE_IMAGE = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGNQDu8EAAGkAQTwPW3IAAAAAElFTkSuQmCC";

function buildVipsProbeArgv(vipsPath, { input, output }) {
    return [vipsPath, "thumbnail", input, output, PROBE_WIDTH, "--size=down", "--output-profile", "srgb", FAIL_ON_DAMAGE];
}

function buildVipsheaderProbeArgv(vipsheaderPath, input) {
    return [vipsheaderPath, "-f", "width", input];
}

function isVipsheaderUsable(probeOutput) { return String(probeOutput).trim() === "1"; }

function isVipsThumbnailUsable(bytes, checksum) {
    try {
        return inspectPng({
            checksum,
            read: (position, length) => bytes.subarray(position, position + length)
        }, bytes.length, { thumbnail: true }).kind === "still";
    } catch (error) {
        if (error instanceof OperationError && error.evidence === "damaged-source") { return false; }
        throw error;
    }
}

function meetsMinimum(version, floor) {
    const actual = version.split(".").map(Number);
    const minimum = floor.split(".").map(Number);
    for (const [index, part] of minimum.entries()) {
        if (actual[index] > part) { return true; }
        if (actual[index] < part) { return false; }
    }
    return true;
}

function reportedVipsVersion(output) {
    return /^vips-(?<version>\d+\.\d+\.\d+)(?:-|$)/u.exec(String(output).trim())?.groups.version ?? null;
}

function versionProblem(output) {
    const found = reportedVipsVersion(output);
    if (!found) { return { cause: "unrecognized-output" }; }
    const minimum = MINIMUM_VIPS_VERSION;
    return meetsMinimum(found, minimum) ? null : { cause: "too-old", found, minimum };
}

module.exports = {
    buildVipsProbeArgv,
    buildVipsheaderProbeArgv,
    VIPSHEADER_PROBE_IMAGE,
    isVipsheaderUsable,
    isVipsThumbnailUsable,
    versionProblem, reportedVipsVersion
};
