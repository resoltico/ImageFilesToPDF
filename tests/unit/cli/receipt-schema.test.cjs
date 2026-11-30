"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { receiptText } = require("../../../src/cli/receipt.js");
const { assertReceipt } = require("../../integration/lib/receipt.cjs");
const schema = require("../../../src/cli/receipt.schema.json");

function receipt() {
    return JSON.parse(receiptText({ state: "incomplete", documents: [{ state: "saved", sources: ["/photo.png"], pages: 1, issues: [], output: "/photo.pdf", fatal: false,
        diagnostics: [{ code: "observer-fault", message: "Optional observer failed.", stack: "private" }] }],
    rejected: [{ path: "/vector.png", name: "vector.png", code: "unsupported-content", stage: "inspection", reason: "Unsupported content.", diagnostic: { loader: "svgload", stack: "private" } }],
    issues: [{ code: "fault", stage: "reporting", params: {}, message: "Useful message.", diagnostic: { stack: "private", nested: [{ stack: "private", text: "stack is text" }] } }],
    diagnostics: [{ code: "workspace-retained", stage: "workspace", message: "Retained work.", diagnostic: { path: "/tmp/run-A12345" } }], elapsedMs: 1000, reviewed: true, extra: "private" }));
}

test("the actual serialized receipt and documented receipt example satisfy the same schema", () => {
    assertReceipt(receipt());
    const text = fs.readFileSync(path.resolve(__dirname, "../../../HEADLESS.md"), "utf8");
    const examples = [...text.matchAll(/```json\n(?<json>[\s\S]*?)\n```/gu)].map((match) => JSON.parse(match.groups.json)).filter((value) => Object.hasOwn(value, "state"));
    assert.equal(examples.length, 1); examples.forEach(assertReceipt);
    for (const field of Object.keys(schema.properties)) { assert.ok(text.includes(`| \`${field}\` |`), field); }
});

test("independent receipt violations are refused rather than silently redefining the documented contract", () => {
    const changes = [
        (value) => { value.rejected[0].message = value.rejected[0].reason; delete value.rejected[0].reason; },
        (value) => { value.rejected[0].message = "Competing field."; },
        (value) => { delete value.documents[0].output; },
        (value) => { value.documents[0].state = "recovered"; delete value.documents[0].output; },
        (value) => { value.documents[0].state = "failed"; },
        (value) => { value.documents[0].state = "failed"; delete value.documents[0].output; value.documents[0].recovery = null; },
        (value) => { value.documents[0].fatal = "yes"; },
        (value) => { value.issues[0].diagnostic.nested[0].stack = "private"; },
        (value) => { value.documents[0].diagnostics[0].stack = "private"; },
        (value) => { delete value.issues[0].params; },
        (value) => { value.state = "cancelled"; }
    ];
    for (const change of changes) { const value = receipt(); change(value); assert.throws(() => assertReceipt(value)); }
    const recovered = receipt(); recovered.documents[0].state = "recovered"; recovered.documents[0].recovery = "/tmp/kept.pdf"; delete recovered.documents[0].output;
    assertReceipt(recovered);
    const failed = receipt(); failed.documents[0].state = "failed"; delete failed.documents[0].output; assertReceipt(failed);
});

test("setup installation hints carry package data rather than pre-rendered text", () => {
    const value = { state: "setup-failed", documents: [], rejected: [], diagnostics: [], issues: [
        { code: "install-hint", stage: "setup", params: { platform: "darwin", packages: ["pdfcpu"] }, message: "Install pdfcpu." }
    ] };
    assertReceipt(value);
    value.issues[0].params.hint = "Install pdfcpu.";
    assert.throws(() => assertReceipt(value));
});

test("runtime refusal receipts identify the detected version or examined paths", () => {
    const value = { state: "setup-failed", documents: [], rejected: [], diagnostics: [], issues: [
        { code: "runtime-unsupported", stage: "setup", params: { minimum: "26.13.1", found: "25.9.0" }, message: "Upgrade Node.js." }
    ] };
    assertReceipt(value);
    delete value.issues[0].params.found;
    assert.throws(() => assertReceipt(value));
    value.issues[0] = { code: "runtime-unavailable", stage: "setup",
        params: { minimum: "26.13.1", found: [{ path: "/tool/node", version: "25.9.0" }, { path: "/other/node" }] }, message: "Upgrade Node.js." };
    assertReceipt(value);
    delete value.issues[0].params.found[0].path;
    assert.throws(() => assertReceipt(value));
});

test("receipt projects declared Windows paths and strips internal data at each record boundary", () => {
    const { nativeWindowsPath } = require("../../../src/cli/paths.js");
    const outcome = {
        state: "incomplete", reviewed: true, elapsedMs: 2000,
        documents: [{ state: "saved", sources: ["C:/input/one.png"], output: "C:/out/one.pdf",
            pages: 1, issues: [], private: true }],
        rejected: [{ code: "unsupported-format", stage: "selection", name: "notes.txt",
            path: "C:/input/notes.txt", reason: "Unsupported.", private: true }],
        issues: [{ code: "fault", stage: "reporting", message: "Synthetic issue.", params: { folder: "C:/out/", stack: "secret" },
            source: "C:/input/one.png", diagnostic: { nested: [{ path: "C:/in/one.png", stack: "secret" }] }, private: true }],
        diagnostics: [{ code: "observer-fault", message: "A value containing the word stack." }]
    };
    const result = JSON.parse(receiptText(outcome, nativeWindowsPath));
    assertReceipt(result);
    assert.equal(result.elapsed, "2 seconds");
    assert.equal(result.documents[0].sources[0], "C:\\input\\one.png");
    assert.equal(result.documents[0].output, "C:\\out\\one.pdf");
    assert.equal(result.rejected[0].path, "C:\\input\\notes.txt");
    assert.equal(result.issues[0].source, "C:\\input\\one.png");
    assert.deepEqual(result.issues[0].params, { folder: "C:\\out\\" });
    assert.deepEqual(result.issues[0].diagnostic, { nested: [{ path: "C:\\in\\one.png" }] });
    assert.doesNotMatch(JSON.stringify(result), /"reviewed"|"elapsedMs"|"private"|"stack":/u);
});
