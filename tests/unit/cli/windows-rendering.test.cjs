"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { nativeWindowsPath } = require("../../../src/cli/paths.js");
const { runOutcome } = require("../../../src/core/outcomes.js");
const { assertReceipt } = require("../../integration/lib/receipt.cjs");

test("the machine result uses native Windows paths without changing confirmed basenames", () => {
    const { resultText } = require("../../../src/cli/receipt.js");
    const outcome = { ...runOutcome([{ state: "saved", sources: ["C:/input/é.png"], target: { kind: "exact-file", path: "C:/output/é.pdf" }, embeddedSourceMetadata: 0,
        output: "C:/output/e\u0301.pdf", pages: 1, issues: [] }]), settings: require("../../../src/core/settings.js").DEFAULT_SETTINGS,
        skipped: [{ path: "C:/input/隠.png", code: "hidden" }], duplicates: [{ path: "C:/input/é.png", admitted: "C:/input/é.png", kind: "image" }] };
    const destination = { kind: "file", path: outcome.documents[0].target.path };
    const parsed = JSON.parse(resultText("convert", { ...outcome, destination }, nativeWindowsPath));
    assertReceipt(parsed);
    assert.deepEqual(parsed.skipped, [{ path: "C:\\input\\隠.png", code: "hidden" }]);
    assert.deepEqual(parsed.duplicates, [{ path: "C:\\input\\é.png", admitted: "C:\\input\\é.png", kind: "image" }]);
    const [document] = parsed.documents;
    assert.equal(document.target.path, "C:\\output\\é.pdf");
    assert.equal(document.output, "C:\\output\\e\u0301.pdf");
    assert.deepEqual(document.sources, ["C:\\input\\é.png"]);
    assert.equal(nativeWindowsPath("file:///C:/source"), "file:///C:/source");
});
