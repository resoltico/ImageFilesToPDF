"use strict";

const { OperationError } = require("../core/errors.js");
const { invalidPdf } = require("../core/pdf-validation.js");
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

// These parser refusals identify corrupt data. Other tool failures may be operational.
const INVALID_CONTEXT = /(?:^|\n)(?:info: prepare PDF context:|validate [^\r\n]+:) read context: (?:xref table: no header version available|root version: missing root dict)$/u;

const INVALID_PAGE_TREE = /(?:^|\n)(?:info: prepare PDF context:|validate [^\r\n]+:) validation error \(obj#:\d+\)(?: \(try --mode=relaxed\))?: catalog: pages: page tree root: cannot dereference page node$/u;

async function checkPdfcpu(operations, argv, label, timeoutMs) {
    try { return await operations.run(argv, label, { readOnly: true, timeoutMs }); }
    catch (error) {
        if (!(error instanceof OperationError)) { throw error; }
        const { diagnostic } = error;
        if (diagnostic?.status === 1 && (INVALID_CONTEXT.test(diagnostic.message) || INVALID_PAGE_TREE.test(diagnostic.message))) {
            throw invalidPdf("pdfStructureInvalid", {}, error);
        }
        throw error;
    }
}

module.exports = { buildPdfcpuInfoArgv, readPageCountFrom, buildPdfcpuValidateArgv, checkPdfcpu };
