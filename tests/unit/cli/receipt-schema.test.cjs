"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const Ajv = require("ajv/dist/2020");
const { assertReceipt } = require("../../integration/lib/receipt.cjs");
const { runOutcome } = require("../../../src/core/outcomes.js");

const schemaText = (name) => require("../../../src/cli/schemas.js").schemaText(name);
const resultText = (operation, result) => require("../../../src/cli/receipt.js").resultText(operation, result);

function saved() {
    return { state: "saved", sources: ["/photo.png"], intended: "/photo.pdf", pages: 1, issues: [], output: "/photo.pdf" };
}

test("machine schema validates an actual result and rejects missing or contradictory confirmation", () => {
    const receipt = JSON.parse(resultText("convert", { ...runOutcome([saved()]), elapsedMs: 50 }));
    assertReceipt(receipt);
    assert.equal(receipt.elapsedMs, 50);
    for (const change of [
        (record) => { delete record.output; },
        (record) => { delete record.intended; },
        (record) => { record.recovery = "/elsewhere.pdf"; },
        (record) => { record.pages = -1; },
        (record) => { record.state = "not-started"; }
    ]) {
        const altered = JSON.parse(JSON.stringify(receipt));
        change(altered.documents[0]);
        assert.throws(() => assertReceipt(altered));
    }
    assertReceipt(JSON.parse(resultText("plan", runOutcome())));
});

test("request schema requires the version, explicit destination and ordered inputs", () => {
    const validate = new Ajv({ allErrors: true }).compile(JSON.parse(schemaText("request")));
    const good = { schemaVersion: 1, inputs: ["one.jpg", "two.jpg"], destination: { kind: "file", path: "out.pdf" }, settings: { quality: 92 } };
    assert.equal(validate(good), true);
    for (const patch of [{ schemaVersion: 2 }, { inputs: [] }, { destination: { kind: "file" } }, { settings: { typo: 1 } }, { recursive: "true" }]) {
        assert.equal(validate({ ...good, ...patch }), false);
    }
});


test("the published schemas enforce placement combinations and document cardinality", () => {
    const { installedSchemas } = require("../../integration/lib/exact-machine.cjs");
    installedSchemas(schemaText);
});

test("the request schema rejects incompatible JSON encodings of otherwise valid fields", () => {
    const validate = new Ajv().compile(JSON.parse(schemaText("request")));
    const request = { schemaVersion: 1, inputs: ["photo.png"], destination: { kind: "beside-sources" },
        settings: { mode: "combined", imageMetadata: "strip", paperSize: "A4", orientation: "Portrait",
            resolutionLimit: 300, quality: 82, background: "#FFFFFF" },
        timestamp: "20261201_010203", order: "given", allowPartial: true, recursive: false };
    assert.equal(validate(request), true);
    for (const change of [{ schemaVersion: "1" }, { inputs: [""] }, { inputs: [12] }, { recursive: 1 },
        { allowPartial: "true" }, { order: "folder" }, { unknown: true }, { timestamp: "2026-12-01" },
        { destination: { kind: "beside-sources", path: "." } }, { destination: { kind: "file", path: "" } }]) {
        assert.equal(validate({ ...request, ...change }), false, JSON.stringify(change));
    }
    for (const change of [{ imageMetadata: "copy" }, { paperSize: "A3" }, { orientation: "Other" },
        { resolutionLimit: 71 }, { resolutionLimit: 1018 }, { quality: 1.5 }, { quality: 0 }, { quality: 101 },
        { background: "#0BAD" }]) {
        assert.equal(validate({ ...request, settings: { ...request.settings, ...change } }), false, JSON.stringify(change));
    }
});

test("saved and recovered paths are disjoint, and declared result records reject unknown fields", () => {
    const result = JSON.parse(resultText("convert", runOutcome([saved()])));
    const [document] = result.documents;
    const issue = { code: "output-exists", stage: "publication", params: { path: document.intended }, message: "Occupied." };
    const incomplete = { ...result, state: "incomplete", issues: [issue] };
    assertReceipt(incomplete);
    for (const replacement of [
        { ...document, output: 1 }, { ...document, recovery: "/unverified.pdf" },
        { ...document, state: "recovered", recovery: "/private/held.pdf" },
        { ...document, pages: 1.5 }, { ...document, sources: [""] }, { ...document, diagnostics: ["opaque"] },
        { ...document, unknown: true }
    ]) {
        assert.throws(() => assertReceipt({ ...incomplete, documents: [replacement] }));
    }
    for (const field of ["code", "stage", "params", "message"]) {
        const patch = { ...issue };
        delete patch[field];
        assert.throws(() => assertReceipt({ ...incomplete, issues: [patch] }));
    }
    assert.throws(() => assertReceipt({ ...incomplete, issues: [{ ...issue, params: [] }] }));
    assert.throws(() => assertReceipt({ ...incomplete, diagnostics: [null] }));
    assert.throws(() => assertReceipt({ ...incomplete, schemaVersion: 2 }));
    assert.throws(() => assertReceipt({ ...incomplete, state: "ready" }));
});

test("complete plan and conversion receipts exclude issues and rejected inputs", () => {
    const issue = { code: "output-exists", stage: "publication", params: { path: "/photo.pdf" }, message: "Occupied." };
    const refusal = { code: "missing", stage: "selection", path: "/absent.png", name: "absent.png", reason: "Missing." };
    const envelope = { schemaVersion: 1, state: "complete", issues: [], diagnostics: [] };
    const plan = { settings: { mode: "combined", imageMetadata: "strip", paperSize: "A4", orientation: "Portrait",
        resolutionLimit: 300, quality: 82, background: "#FFFFFF" }, destination: { kind: "beside-sources" },
    provisionalNames: false, duplicates: [{ path: "/alias.png", admitted: "/photo.png" }], skipped: ["/note.txt"],
    rejected: [], documents: [{ sources: ["/photo.png"], intended: "/photo.pdf" }] };
    const planning = { ...envelope, operation: "plan", plan };
    assertReceipt(planning);
    assertReceipt({ ...planning, state: "incomplete", issues: [issue], plan: { ...plan, rejected: [refusal] } });
    assert.throws(() => assertReceipt({ ...planning, issues: [issue] }));
    for (const fields of [{ rejected: [refusal] }, { documents: [] }, { provisionalNames: "false" },
        { duplicates: [{ path: "/alias.png" }] }, { skipped: [false] }]) {
        assert.throws(() => assertReceipt({ ...planning, plan: { ...plan, ...fields } }));
    }
    const conversion = { ...envelope, operation: "convert", rejected: [], documents: [saved()] };
    assertReceipt(conversion);
    for (const fields of [{ issues: [issue] }, { rejected: [refusal] }, { documents: [{ ...saved(), issues: [issue] }] }]) {
        assert.throws(() => assertReceipt({ ...conversion, ...fields }));
    }
});

test("schemas advertise the version and reject records missing one independently required field", () => {
    const schemas = new Ajv({ allErrors: true });
    for (const name of ["request", "result"]) {
        const schema = JSON.parse(schemaText(name));
        assert.equal(schema.$schema, "https://json-schema.org/draft/2020-12/schema");
        assert.equal(schema.title, `Image Files to PDF ${name} v1`);
        schemas.compile(schema);
    }
    const result = { schemaVersion: 1, operation: "convert", state: "incomplete", issues: [], diagnostics: [], documents: [], rejected: [] };
    assertReceipt(result);
    for (const field of Object.keys(result)) {
        const copy = { ...result };
        delete copy[field];
        assert.throws(() => assertReceipt(copy), field);
    }
    const selected = { code: "missing", stage: "selection", path: "/none.png", name: "none.png", reason: "Missing." };
    assertReceipt({ ...result, rejected: [selected] });
    for (const field of Object.keys(selected)) {
        const copy = { ...selected };
        delete copy[field];
        assert.throws(() => assertReceipt({ ...result, rejected: [copy] }), field);
    }
});

test("document issue and recovery constraints also apply within incomplete results", () => {
    const result = { schemaVersion: 1, operation: "convert", state: "incomplete", issues: [], diagnostics: [], rejected: [] };
    const issue = { code: "publish-failed", stage: "publication", params: {}, message: "Publication failed.", source: "/photo.png" };
    const record = { state: "recovered", intended: "/out/result.pdf", sources: ["/photo.png"], pages: 1, issues: [issue],
        recovery: "/private/result.pdf" };
    assertReceipt({ ...result, documents: [record] });
    for (const fields of [{ recovery: undefined }, { issues: [{ ...issue, source: 3 }] }, { state: "failed" }]) {
        assert.throws(() => assertReceipt(JSON.parse(JSON.stringify({ ...result, documents: [{ ...record, ...fields }] }))));
    }
});

test("request schemas require their envelope and distinguish custom colors from the preset menu", () => {
    const validate = new Ajv().compile(JSON.parse(schemaText("request")));
    const request = { schemaVersion: 1, inputs: ["image.png"], destination: { kind: "beside-sources" },
        order: "natural", settings: { background: " #C7DAE8 " } };
    assert.equal(validate(request), true);
    for (const field of ["schemaVersion", "inputs", "destination"]) {
        const incomplete = { ...request };
        delete incomplete[field];
        assert.equal(validate(incomplete), false, field);
    }
    const exact = { ...request, destination: { kind: "directory", path: "/out" } };
    delete exact.settings;
    assert.equal(validate(exact), false);
    assert.equal(validate({ ...exact, settings: { mode: "separate" } }), true);
});

test("the result contract rejects an unknown document state even without a path claim", () => {
    const receipt = { schemaVersion: 1, operation: "convert", state: "incomplete", issues: [], diagnostics: [], rejected: [],
        documents: [{ state: "garbled", sources: ["/in/a.png"], pages: 0, intended: "/out/a.pdf", issues: [] }] };
    assert.throws(() => assertReceipt(receipt));
    receipt.documents[0].state = "failed";
    assertReceipt(receipt);
});
