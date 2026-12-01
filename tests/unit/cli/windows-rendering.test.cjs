"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { nativeWindowsPath } = require("../../../src/cli/paths.js");
const { runOutcome } = require("../../../src/core/outcomes.js");
const { assertReceipt } = require("../../integration/lib/receipt.cjs");

test("the machine result uses native Windows paths without changing confirmed basenames", () => {
    const { resultText } = require("../../../src/cli/receipt.js");
    const outcome = runOutcome([{ state: "saved", sources: ["C:/input/é.png"], intended: "C:/output/é.pdf",
        output: "C:/output/e\u0301.pdf", pages: 1, issues: [] }]);
    const parsed = JSON.parse(resultText("convert", outcome, nativeWindowsPath));
    assertReceipt(parsed);
    const [document] = parsed.documents;
    assert.equal(document.intended, "C:\\output\\é.pdf");
    assert.equal(document.output, "C:\\output\\e\u0301.pdf");
    assert.deepEqual(document.sources, ["C:\\input\\é.png"]);
    assert.equal(nativeWindowsPath("file:///C:/source"), "file:///C:/source");
});
