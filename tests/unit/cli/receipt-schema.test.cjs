"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const Ajv = require("ajv/dist/2020");

const SETTINGS = { imageMetadata: "strip", paperSize: "A4", orientation: "Portrait", marginPercent: "0",
    resolutionLimit: 300, quality: 82, background: "#FFFFFF" };
const DESTINATION = { kind: "file", path: "/photo.pdf" };
const ENVELOPE = { schemaVersion: 4, contract: "image-files-to-pdf/result/verified-pages", toolVersion: "7.0.0", provenance: { build: "test", node: "26.15.1", tools: [] }, duplicates: [], skipped: [], rejected: [], issues: [], diagnostics: [] };
const { runOutcome } = require("../../../src/core/outcomes.js");

const schemaText = (name) => require("../../../src/cli/schemas.js").schemaText(name);

const { assertReceipt } = require("../../integration/lib/receipt.cjs");

const loaded = {};
test.before(() => {
    Object.assign(loaded, require("../../../src/cli/receipt.js"));
});
const resultText = (operation, result) => loaded.resultText(operation, result, loaded.displayPath);

function saved(kind = "exact-file") {
    return { state: "saved", sources: ["/photo.png"], target: { kind, path: "/photo.pdf" }, embeddedSourceMetadata: 0, pages: 1, issues: [], output: "/photo.pdf" };
}

test("machine schema validates an actual result and rejects missing or contradictory confirmation", () => {
    const receipt = JSON.parse(resultText("convert", { ...runOutcome([saved()]), settings: SETTINGS, destination: DESTINATION, elapsedMs: 50 }));
    assertReceipt(receipt);
    assert.throws(() => assertReceipt({ ...receipt, destination: null }));
    assert.throws(() => assertReceipt({ ...receipt, settings: null }));
    for (const background of ["ffffff", "#ffffff", "#FFFFF", "#FFFFFF0"]) {
        assert.throws(() => assertReceipt({ ...receipt, settings: { ...receipt.settings, background } }));
    }
    assert.equal(receipt.elapsedMs, 50);
    const [, conversion] = JSON.parse(schemaText("result")).oneOf;
    assert.equal(conversion.properties.elapsedMs.description, "Monotonic milliseconds of conversion work, from start to receipt, excluding time spent waiting for the user.");
    for (const elapsedMs of [-1, "50", 1.5]) { assert.throws(() => assertReceipt({ ...receipt, elapsedMs })); }
    for (const change of [
        (record) => { delete record.output; },
        (record) => { delete record.target; },
        (record) => { delete record.embeddedSourceMetadata; },
        (record) => { record.target.kind = "automatic"; },
        (record) => { record.target.occupancy = "available"; },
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

test("plans declare an advisory claim strategy and validate filesystem diagnoses", () => {
    const plan = { settings: SETTINGS, destination: DESTINATION, documents: [{
        sources: ["/photo.png"],
        target: { kind: "exact-file", path: "/photo.pdf", occupancy: "available", claimHint: "exclusive-create-expected" }
    }] };
    const issue = { code: "publication", stage: "publication", params: { filesystem: "read-only" }, message: "Read-only volume." };
    const receipt = { ...ENVELOPE, state: "incomplete", operation: "plan", plan, issues: [issue] };
    assertReceipt(receipt);
    const [document] = plan.documents;
    assertReceipt({ ...receipt, plan: { ...plan, documents: [{ ...document,
        target: { ...document.target, claimHint: "unknown" } }] } });
    assert.throws(() => assertReceipt({ ...receipt, issues: [{ ...issue, params: { filesystem: "fake" } }] }));
    assert.throws(() => assertReceipt({ ...receipt, issues: [{ ...issue, params: { filesystem: "name-too-long" } }] }));
    assert.throws(() => assertReceipt({ ...receipt, plan: { ...plan, documents: [{ ...document,
        target: { ...document.target, claimHint: "" } }] } }));
    assert.throws(() => assertReceipt({ ...receipt, plan: { ...plan, documents: [{ ...document,
        target: { ...document.target, claimHint: "guaranteed" } }] } }));
});

test("request schema requires the version, explicit destination and ordered inputs", () => {
    const validate = new Ajv({ allErrors: true }).compile(JSON.parse(schemaText("request")));
    const good = { schemaVersion: 3, contract: "image-files-to-pdf/request/page-layout", inputs: ["one.jpg", "two.jpg"], destination: { kind: "file", path: "out.pdf" }, settings: { quality: 92 } };
    assert.equal(validate(good), true);
    for (const patch of [{ schemaVersion: 1 }, { inputs: [] }, { destination: { kind: "file" } }, { settings: { typo: 1 } }, { recursive: "true" }]) {
        assert.equal(validate({ ...good, ...patch }), false);
    }
});


test("the published schemas enforce placement combinations and document cardinality", () => {
    const { installedSchemas } = require("../../integration/lib/exact-machine.cjs");
    installedSchemas(schemaText);
});

test("the request schema rejects incompatible JSON encodings of otherwise valid fields", () => {
    const validate = new Ajv().compile(JSON.parse(schemaText("request")));
    const request = { schemaVersion: 3, contract: "image-files-to-pdf/request/page-layout", inputs: ["photo.png"], destination: { kind: "beside-sources", mode: "combined", timestamp: "20261201_010203" },
        settings: { imageMetadata: "strip", paperSize: "A4", orientation: "Portrait", marginPercent: "0",
            resolutionLimit: 300, quality: 82, background: "#FFFFFF" },
        order: "given", allowPartial: true, recursive: false };
    assert.equal(validate(request), true);
    for (const change of [{ schemaVersion: "1" }, { inputs: [""] }, { inputs: [12] }, { recursive: 1 },
        { allowPartial: "true" }, { order: "folder" }, { unknown: true }, { timestamp: "2026-12-01" },
        { destination: { kind: "beside-sources", path: "." } }, { destination: { kind: "file", path: "" } }]) {
        assert.equal(validate({ ...request, ...change }), false, JSON.stringify(change));
    }
    for (const change of [{ imageMetadata: "copy" }, { paperSize: "Other" }, { orientation: "Other" },
        { resolutionLimit: 71 }, { resolutionLimit: 1018 }, { quality: 1.5 }, { quality: 0 }, { quality: 101 },
        { background: "#0BAD" }]) {
        assert.equal(validate({ ...request, settings: { ...request.settings, ...change } }), false, JSON.stringify(change));
    }
});

test("saved and recovered paths are disjoint, and declared result records reject unknown fields", () => {
    const result = JSON.parse(resultText("convert", { ...runOutcome([saved()]), settings: SETTINGS, destination: DESTINATION }));
    const [document] = result.documents;
    const issue = { code: "output-exists", stage: "publication", params: { path: document.target.path }, message: "Occupied." };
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
    assert.throws(() => assertReceipt({ ...incomplete, schemaVersion: 3 }));
    assert.throws(() => assertReceipt({ ...incomplete, contract: undefined }));
    assert.throws(() => assertReceipt({ ...incomplete, state: "ready" }));
});

test("complete plan and conversion receipts exclude issues and rejected inputs", () => {
    const issue = { code: "output-exists", stage: "publication", params: { path: "/photo.pdf" }, message: "Occupied." };
    const refusal = { code: "missing", stage: "selection", path: "/absent.png", name: "absent.png", reason: "Missing." };
    const envelope = { ...ENVELOPE, state: "complete" };
    const plan = { settings: { imageMetadata: "strip", paperSize: "A4", orientation: "Portrait", marginPercent: "0",
        resolutionLimit: 300, quality: 82, background: "#FFFFFF" }, destination: { kind: "beside-sources", mode: "combined" },
        documents: [{ sources: ["/photo.png"], target: { kind: "automatic", path: "/photo.pdf", occupancy: "available" } }] };
    const planning = { ...envelope, operation: "plan", plan,
        duplicates: [{ path: "/alias.png", admitted: "/photo.png", kind: "image" }], skipped: [{ path: "/note.txt", code: "unsupported-format" }] };
    assertReceipt(planning);
    for (const target of [undefined, { kind: "automatic", path: "/photo.pdf" },
        { kind: "exact-file", path: "/photo.pdf", occupancy: "available" },
        { kind: "automatic", path: "/photo.pdf", occupancy: "unoccupied" }]) {
        assert.throws(() => assertReceipt({ ...planning, plan: { ...plan, documents: [{ sources: ["/photo.png"], target }] } }));
    }
    assert.throws(() => assertReceipt({ ...planning, schemaVersion: 3 }));
    assertReceipt({ ...planning, state: "incomplete", issues: [issue], rejected: [refusal] });
    assert.throws(() => assertReceipt({ ...planning, issues: [issue] }));
    for (const fields of [{ rejected: [refusal] }, { documents: [] }, { provisionalNames: "false" },
        { duplicates: [{ path: "/alias.png" }] }, { skipped: [false] }]) {
        assert.throws(() => assertReceipt({ ...planning, plan: { ...plan, ...fields } }));
    }
    for (const patch of [{ rejected: [refusal] }, { skipped: ["/note.txt"] },
        { skipped: [{ path: "/note.txt", code: "unknown" }] }, { duplicates: [{ path: "/alias.png" }] }]) {
        assert.throws(() => assertReceipt({ ...planning, ...patch }));
    }
    const conversion = { ...envelope, operation: "convert", destination: { kind: "beside-sources", mode: "combined" }, settings: SETTINGS, documents: [saved("automatic")] };
    assertReceipt(conversion);
    for (const fields of [{ issues: [issue] }, { rejected: [refusal] }, { documents: [{ ...saved(), issues: [issue] }] }]) {
        assert.throws(() => assertReceipt({ ...conversion, ...fields }));
    }
});

test("machine refusal codes include every declared reason and reject an undeclared one", () => {
    const { REFUSAL_CODES } = require("../../../src/core/refusal-codes.js");
    const refusal = { stage: "inspection", path: "/photo.jpg", name: "photo.jpg", reason: "Source refused." };
    const envelope = { ...ENVELOPE, state: "incomplete", operation: "plan", plan: null };
    assertReceipt({ ...envelope, rejected: REFUSAL_CODES.map((code) => ({ ...refusal, code })) });
    assert.throws(() => assertReceipt({ ...envelope, rejected: [{ ...refusal, code: "undeclared" }] }));
});

test("each planned target has the policy declared by its destination", () => {
    for (const [destination, kind] of [
        [{ kind: "file", path: "/out/result.pdf" }, "exact-file"],
        [{ kind: "directory", path: "/out" }, "exact-directory"],
        [{ kind: "beside-sources", mode: "combined" }, "automatic"]
    ]) {
        const target = { kind, path: "/out/result.pdf", occupancy: "available" };
        const receipt = { ...ENVELOPE, state: "complete", operation: "plan", plan: {
            settings: SETTINGS, destination, documents: [{ sources: ["/input.png"], target }]
        } };
        assertReceipt(receipt);
        for (const other of ["exact-file", "exact-directory", "automatic"].filter((choice) => choice !== kind)) {
            target.kind = other;
            assert.throws(() => assertReceipt(receipt));
        }
    }
});

test("schemas advertise the version and reject records missing one independently required field", () => {
    const schemas = new Ajv({ allErrors: true });
    for (const name of ["request", "result"]) {
        const schema = JSON.parse(schemaText(name));
        assert.equal(schema.$schema, "https://json-schema.org/draft/2020-12/schema");
        assert.equal(schema.title, `Image Files to PDF ${name} v${name === "request" ? 3 : 4}`);
        schemas.compile(schema);
    }
    const result = { ...ENVELOPE, operation: "convert", state: "incomplete", destination: null, settings: null, documents: [] };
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
    const result = { ...ENVELOPE, operation: "convert", state: "incomplete", destination: DESTINATION, settings: SETTINGS };
    const issue = { code: "publish-failed", stage: "publication", params: {}, message: "Publication failed.", source: "/photo.png" };
    const record = { state: "recovered", target: { kind: "exact-file", path: "/out/result.pdf" }, embeddedSourceMetadata: 0, sources: ["/photo.png"], pages: 1, issues: [issue],
        recovery: "/private/result.pdf" };
    assertReceipt({ ...result, documents: [record] });
    assert.throws(() => assertReceipt({ ...result, settings: null, documents: [record] }));
    assert.throws(() => assertReceipt({ ...result, destination: null, documents: [record] }));
    for (const fields of [{ recovery: undefined }, { issues: [{ ...issue, source: 3 }] }, { state: "failed" }]) {
        assert.throws(() => assertReceipt(JSON.parse(JSON.stringify({ ...result, documents: [{ ...record, ...fields }] }))));
    }
});

test("request schemas require their envelope and distinguish custom colors from the preset menu", () => {
    const validate = new Ajv().compile(JSON.parse(schemaText("request")));
    const request = { schemaVersion: 3, contract: "image-files-to-pdf/request/page-layout", inputs: ["image.png"], destination: { kind: "beside-sources", mode: "combined" },
        order: "natural", settings: { background: " #C7DAE8 " } };
    assert.equal(validate(request), true);
    for (const field of ["schemaVersion", "contract", "inputs", "destination"]) {
        const incomplete = { ...request };
        delete incomplete[field];
        assert.equal(validate(incomplete), false, field);
    }
    const exact = { ...request, destination: { kind: "directory", path: "/out" } };
    delete exact.settings;
    assert.equal(validate(exact), true);
    assert.equal(validate({ ...exact, settings: { mode: "separate" } }), false);
});

test("the result contract rejects an unknown document state even without a path claim", () => {
    const receipt = { ...ENVELOPE, operation: "convert", state: "incomplete", destination: DESTINATION, settings: SETTINGS,
        documents: [{ state: "garbled", sources: ["/in/a.png"], pages: 0, target: { kind: "exact-file", path: "/out/a.pdf" }, embeddedSourceMetadata: 0, issues: [] }] };
    assert.throws(() => assertReceipt(receipt));
    receipt.documents[0].state = "failed";
    assertReceipt(receipt);
});


test("result provenance remains constrained even when conversion is incomplete", () => {
    const planning = { ...ENVELOPE, state: "incomplete", operation: "plan", plan: null };
    const convert = { ...ENVELOPE, state: "incomplete", operation: "convert", destination: null, settings: null, documents: [] };
    assertReceipt(planning);
    assertReceipt(convert);
    assertReceipt({ ...convert, state: "setup-failed" });
    assert.throws(() => assertReceipt({ ...convert, elapsedMs: 0 }));
    assert.throws(() => assertReceipt({ ...convert, settings: SETTINGS }));
    assert.throws(() => assertReceipt({ ...convert, destination: DESTINATION }));
    for (const toolVersion of ["", 600]) {
        assert.throws(() => assertReceipt({ ...planning, toolVersion }));
    }
    const failed = { state: "failed", sources: ["/photo.png"], target: { kind: "exact-file", path: "/photo.pdf" }, embeddedSourceMetadata: 0, pages: 0, issues: [] };
    assert.throws(() => assertReceipt({ ...convert, documents: [failed] }));
    assertReceipt({ ...convert, destination: DESTINATION, settings: SETTINGS, documents: [failed] });
    assert.throws(() => assertReceipt({ ...convert, destination: DESTINATION, settings: SETTINGS,
        documents: [{ ...failed, pages: 1, embeddedSourceMetadata: 1 }] }));
    assert.throws(() => assertReceipt({ ...convert, documents: [saved()] }));
    for (const settings of [false, {}, { ...SETTINGS, background: "c7dae8" }]) {
        assert.throws(() => assertReceipt({ ...convert, settings, documents: [failed] }));
    }
});

test("result schemas distinguish repeated folders from admitted image identities", () => {
    const envelope = { ...ENVELOPE, state: "incomplete", operation: "plan", plan: null };
    const earlier = { path: "/empty", admitted: "/empty" };
    for (const kind of ["folder", "image"]) {
        assertReceipt({ ...envelope, duplicates: [{ ...earlier, kind }] });
    }
    for (const duplicate of [earlier, { ...earlier, kind: "unclassified" }]) {
        assert.throws(() => assertReceipt({ ...envelope, duplicates: [duplicate] }));
    }
});

test("the machine schemas constrain placement in requests and conversion results", () => {
    const ajv = new Ajv();
    const request = ajv.compile(JSON.parse(schemaText("request")));
    const result = ajv.compile(JSON.parse(schemaText("result")));
    const inputs = ["photo.png"];
    const { destination: automatic } = JSON.parse(resultText("convert", { ...runOutcome(), destination: { kind: "beside-sources", mode: "separate" } }));
    const accept = (destination) => request({ schemaVersion: 3, contract: "image-files-to-pdf/request/page-layout", inputs, destination });
    assert.equal(accept(automatic), true);
    for (const timestamp of [123, "", "20261201", "20261201_010203x", "20261201T010203"]) {
        assert.equal(accept({ ...automatic, mode: "combined", timestamp }), false);
    }
    assert.equal(accept({ ...automatic, timestamp: "20261201_010203" }), false);
    assert.equal(accept({ ...automatic, mode: "combined", timestamp: "20261201_010203" }), true);
    for (const destination of [{ kind: "beside-sources" }, { kind: "beside-sources", mode: "global" }, { mode: "combined" }]) {
        assert.equal(accept(destination), false);
    }
    const receipt = JSON.parse(resultText("convert", runOutcome()));
    assert.equal(result(receipt), true);
    for (const destination of [12, "", { kind: "file" }, { kind: "directory", path: "/out", mode: "separate" }]) {
        assert.equal(result({ ...receipt, destination }), false);
    }
});

test("null identifies a usage refusal without a plan or document payload", () => {
    const issue = { code: "usage", stage: "request", params: {}, message: "Choose an operation." };
    const refusal = { ...ENVELOPE, state: "invalid-request", operation: null, issues: [issue] };
    assertReceipt(refusal);
    for (const patch of [{ issues: [] }, { state: "complete" }, { plan: null }, { documents: [] }]) {
        assert.throws(() => assertReceipt({ ...refusal, ...patch }));
    }
});

test("the machine schema recognizes each tool check cause and rejects an unknown one", () => {
    const result = (cause) => ({ ...ENVELOPE, state: "incomplete", operation: "plan", plan: null, issues: [{
        code: "tool-unusable", stage: "setup", params: { name: "vips", cause }, message: "Capability check failed."
    }] });
    for (const cause of ["missing", "not-executable", "not-started", "timed-out", "unrecognized-output", "too-old", "failed"]) {
        assertReceipt(result(cause));
    }
    assert.throws(() => assertReceipt(result("other")));
});

test("native timeout receipts retain the caller stage and native diagnosis", () => {
    const { commandOutput } = require("../../../src/engine/processes.js");
    const { failedRun } = require("../../../src/core/outcomes.js");
    const timedOut = { status: null, error: "Native time budget exhausted.", cause: "timeout", settlement: "uncertain" };
    assert.throws(() => commandOutput(timedOut, ["vips", "thumbnail"], "checking the image", true), (error) => {
        const receipt = JSON.parse(resultText("plan", failedRun(error)));
        assertReceipt(receipt);
        const [issue] = receipt.issues;
        assert.equal(issue.code, "native-timeout");
        assert.equal(issue.stage, "setup");
        assert.deepEqual(issue.params, { label: "checking the image" });
        assert.equal(issue.diagnostic.message, timedOut.error);
        return true;
    });
});
