"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");
const {
    buildPdfcpuInfoArgv,
    readPageCountFrom,
    buildPdfcpuValidateArgv, checkPdfcpu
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


test("pdfcpu parser refusals identify invalid bytes while operational failures retain their meaning", async () => {
    const { OperationError } = require("../../../src/core/errors.js");
    const cases = [
        [1, "info: prepare PDF context: read context: xref table: no header version available", "invalid-pdf"],
        [1, "validate /private/previous.pdf: read context: root version: missing root dict", "invalid-pdf"],
        [1, "info: prepare PDF context: validation error (obj#:2): catalog: pages: page tree root: cannot dereference page node", "invalid-pdf"],
        [1, "validate /private/previous.pdf: validation error (obj#:12) (try --mode=relaxed): catalog: pages: page tree root: cannot dereference page node", "invalid-pdf"],
        [1, "info: prepare PDF context: validation error (obj#:2): input/output error", undefined],
        [1, "info: prepare PDF context: validation error (obj#:2): catalog: pages: page tree root: cannot dereference page node: input/output error", undefined],
        [1, "info: prepare PDF context: read context: xref table: no header version available: input/output error", undefined],
        [1, "info: open private PDF: input/output error", undefined],
        [1, "unrelated prepare PDF context: read context: xref table: no header version available", undefined],
        [undefined, "info: prepare PDF context: read context: xref table: no header version available", undefined]
    ];
    for (const [status, message, evidence] of cases) {
        const original = new OperationError("The PDF tool failed.", { diagnostic: { status, message }, command: "[pdfcpu]" });
        const operations = { run() { throw original; } };
        await assert.rejects(() => checkPdfcpu(operations, ["pdfcpu"], "reading", 100), (error) => {
            assert.equal(error.evidence, evidence);
            assert.equal(error.diagnostic.message, message);
            assert.equal(error.command, "[pdfcpu]");
            assert.equal(error.cause ?? error, original);
            return true;
        });
    }
    const failure = new OperationError("Tool startup failed without a diagnostic.");
    await assert.rejects(() => checkPdfcpu({ run() { throw failure; } }, ["pdfcpu"], "reading", 100), (error) => error === failure);
    const fault = Object.assign(new TypeError("Unexpected fault."), {
        diagnostic: { status: 1, message: cases[0][1] }
    });
    const operations = { run() { throw fault; } };
    await assert.rejects(() => checkPdfcpu(operations, ["pdfcpu"], "reading", 100), (error) => error === fault);
});
