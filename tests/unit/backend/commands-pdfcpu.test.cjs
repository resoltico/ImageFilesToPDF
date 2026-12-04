"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");
const {
    buildPdfcpuInfoArgv,
    readPageCountFrom,
    buildPdfcpuValidateArgv
} = require("../../../src/backend/pdfcpu.js");
test("pdfcpu validation is strict and independent of user configuration", () => {
    assert.deepEqual(buildPdfcpuValidateArgv("pdfcpu", "/tmp/output.pdf"),
        ["pdfcpu", "validate", "--conf", "disable", "--mode=strict", "/tmp/output.pdf"]);
});

test("pdfcpu page counting is independent of user configuration", () => {
    assert.deepEqual(buildPdfcpuInfoArgv("pdfcpu", "/tmp/output.pdf"),
        ["pdfcpu", "info", "--conf", "disable", "/tmp/output.pdf"]);
});

test("a PDF that reports no page count reads as none", () => {
    // The count is asked for only to catch a writer that omitted pages,
    // so output that does not carry one must not read as a number of pages.
    assert.equal(readPageCountFrom("          Page count: 4\n"), 4);
    assert.equal(readPageCountFrom("Page count: 4000"), 4000);
    // pdfcpu pads the label; a version that stopped would still be read.
    assert.equal(readPageCountFrom("Page count:4"), 4);
    assert.equal(readPageCountFrom("pdfcpu: no such file\n"), 0);
    assert.equal(readPageCountFrom(""), 0);
});

test("a page count reads from Windows line endings too", () => {
    assert.equal(readPageCountFrom("PDF version: 1.7\r\nPage count: 3\r\nPage size: A4\r\n"), 3);
});
