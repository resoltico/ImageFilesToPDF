"use strict";

const { positiveIntegerFrom } = require("../core/numbers.js");

function buildPdfcpuInfoArgv(pdfcpuPath, outputPath) {
    return [pdfcpuPath, "info", "--conf", "disable", outputPath];
}

// The value stops before a line break of either kind, so Windows output reads too.
const PAGE_COUNT = /^\s*Page count:[ \t]*(?<value>[^\r\n]*)/gmu;

function readPageCountFrom(infoOutput) {
    const matches = [...String(infoOutput).matchAll(PAGE_COUNT)];

    return matches.length === 1 ? positiveIntegerFrom(matches[0].groups.value) : 0;
}

function buildPdfcpuValidateArgv(pdfcpuPath, outputPath) {
    return [pdfcpuPath, "validate", "--conf", "disable", "--mode=strict", outputPath];
}

module.exports = { buildPdfcpuInfoArgv, readPageCountFrom, buildPdfcpuValidateArgv };
