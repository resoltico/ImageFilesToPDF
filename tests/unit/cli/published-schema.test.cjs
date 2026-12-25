"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const Ajv = require("ajv/dist/2020");

const SETTINGS = { imageMetadata: "strip", paperSize: "A4", orientation: "Portrait", marginPercent: "0",
    resolutionLimit: 300, quality: 82, background: "#FFFFFF" };
const DESTINATION = { kind: "file", path: "/photo.pdf" };
const ENVELOPE = { schemaVersion: 4, contract: "image-files-to-pdf/result/page-evidence", toolVersion: "7.0.0", provenance: { build: "test", node: "26.15.1", tools: [] }, duplicates: [], skipped: [], rejected: [], issues: [], diagnostics: [] };
const schemaText = (name) => require("../../../src/cli/schemas.js").schemaText(name);

const { assertReceipt } = require("../../integration/lib/receipt.cjs");

function saved(kind = "exact-file") {
    return { state: "saved", sources: ["/photo.png"], target: { kind, path: "/photo.pdf" }, embeddedSourceMetadata: 0, pages: 1, issues: [], output: "/photo.pdf" };
}

test("settings and doctor schemas advertise their supported dialect and version", () => {
    for (const name of ["settings", "doctor"]) {
        const { $schema, title } = JSON.parse(schemaText(name));
        assert.equal($schema, "https://json-schema.org/draft/2020-12/schema");
        assert.equal(title, `Image Files to PDF ${name} v1`);
    }
});

test("settings files accept partial layers while requests and results require consistent page settings", () => {
    const ajv = new Ajv();
    const validateFile = ajv.compile(JSON.parse(schemaText("settings")));
    const validateRequest = ajv.compile(JSON.parse(schemaText("request")));
    const validateResult = ajv.compile(JSON.parse(schemaText("result")));
    const request = { schemaVersion: 3, contract: "image-files-to-pdf/request/page-layout", inputs: ["photo.png"], destination: DESTINATION };
    const conversion = { ...ENVELOPE, state: "complete", operation: "convert", destination: DESTINATION, documents: [saved()] };
    const dimensions = { customWidthMicrometres: 210000, customHeightMicrometres: 300000 };
    const custom = { paperSize: "Custom", ...dimensions };
    const actual = { fitMode: "actual-size", physicalPpi: 240 };
    for (const settings of [{}, { paperSize: "Custom" }, dimensions, { fitMode: "actual-size" }, { physicalPpi: 240 },
        { background: " fffFff " }]) {
        assert.equal(validateFile({ schemaVersion: 1, settings }), true, JSON.stringify(settings));
    }
    for (const sample of [{ settings: {} }, { schemaVersion: 2, settings: {} }, { schemaVersion: 1 },
        { schemaVersion: 1, settings: { customWidthMicrometres: 210000 } },
        { schemaVersion: 1, settings: { customHeightMicrometres: 300000 } },
        { schemaVersion: 1, settings: { mode: "combined" } }, { schemaVersion: 1, settings: [] }]) {
        assert.equal(validateFile(sample), false, JSON.stringify(sample));
    }
    for (const settings of [custom, actual, { ...custom, ...actual }]) {
        assert.equal(validateRequest({ ...request, settings }), true);
        assert.equal(validateResult({ ...conversion, settings: { ...SETTINGS, ...settings } }), true);
    }
    for (const settings of [{ paperSize: "Custom" }, { paperSize: "Custom", customWidthMicrometres: 210000 },
        { paperSize: "Custom", customHeightMicrometres: 300000 }, dimensions, { paperSize: "A4", ...dimensions },
        { fitMode: "actual-size" }, { physicalPpi: 240 }, { fitMode: "fill-crop", physicalPpi: 240 }]) {
        assert.equal(validateRequest({ ...request, settings }), false, JSON.stringify(settings));
        assert.equal(validateResult({ ...conversion, settings: { ...SETTINGS, ...settings } }), false, JSON.stringify(settings));
    }
    for (const field of Object.keys(SETTINGS)) {
        const settings = { ...SETTINGS };
        delete settings[field];
        assert.equal(validateResult({ ...conversion, settings }), false, field);
    }
});

test("a plan requires a settings, destination and documents description", () => {
    const plan = { settings: SETTINGS, destination: DESTINATION, documents: [] };
    const receipt = { ...ENVELOPE, operation: "plan", state: "incomplete", plan };
    assertReceipt(receipt);
    assertReceipt({ ...receipt, plan: { ...plan, rasterBudgetLimitedPages: 1 } });
    for (const field of Object.keys(plan)) {
        const incomplete = { ...plan };
        delete incomplete[field];
        assert.throws(() => assertReceipt({ ...receipt, plan: incomplete }), undefined, field);
    }
    assert.throws(() => assertReceipt({ ...receipt, plan: { ...plan, rasterBudgetLimitedPages: -1 } }));
});

test("directory setup issues use their own filesystem reasons", () => {
    const receipt = { ...ENVELOPE, operation: "plan", state: "setup-failed", plan: null };
    const setupIssue = { code: "setup-directory", stage: "setup", params: { filesystem: "name-too-long" }, message: "Path too long." };
    assertReceipt({ ...receipt, issues: [setupIssue] });
    assert.throws(() => assertReceipt({ ...receipt, issues: [{ ...setupIssue, params: { filesystem: "fake" } }] }));
    assert.throws(() => assertReceipt({ ...receipt, issues: [{ ...setupIssue, code: "publication" }] }));
});

test("result provenance accepts declared tool observations only", () => {
    const receipt = { ...ENVELOPE, operation: "plan", state: "incomplete", plan: null };
    const tools = [
        { name: "vips", origin: "discovery", version: "8.19.0", status: "passed" },
        { name: "vipsheader", origin: "override", version: null, status: "failed" },
        { name: "vips", origin: "finder", version: null, status: "unconfirmed" }
    ];
    const withTools = (observations) => ({ ...receipt, provenance: { ...receipt.provenance, tools: observations } });
    for (const tool of tools) { assertReceipt(withTools([tool])); }
    for (const patch of [{ name: "convert" }, { origin: "cli" }, { version: 8 }, { status: "healthy" }, { path: "/usr/bin/vips" }]) {
        assert.throws(() => assertReceipt(withTools([{ ...tools[0], ...patch }])));
    }
    for (const field of Object.keys(tools[0])) {
        const missing = { ...tools[0] };
        delete missing[field];
        assert.throws(() => assertReceipt(withTools([missing])), undefined, field);
    }
});

test("doctor schemas distinguish scope and check status and require the check identity", () => {
    const validate = new Ajv().compile(JSON.parse(schemaText("doctor")));
    const node = { id: "node", status: "passed", remedy: "", version: "26.15.1" };
    const tool = { id: "vipsheader", status: "failed", remedy: "Install libvips.", origin: "discovery", version: null };
    const scratch = { id: "probe-scratch", status: "unconfirmed", remedy: "Check temporary storage.", scratchRetained: false };
    const report = { schemaVersion: 1, scope: "inspection", healthy: false, checks: [node, tool, scratch] };
    const healthyReport = { ...report, scope: "conversion", healthy: true, checks: [node] };
    assert.equal(validate(report), true);
    assert.equal(validate(healthyReport), true);
    assert.equal(validate({ ...healthyReport, checks: [] }), false);
    for (const patch of [{ schemaVersion: 2 }, { scope: "planning" }, { healthy: "false" },
        { checks: [{ ...tool, status: "skipped" }] }, { checks: [{ ...tool, version: false }] },
        { checks: [{ ...tool, path: "" }] }, { checks: [{ ...scratch, scratchRetained: "false" }] },
        { checks: [{ ...tool, extra: true }] }, { extra: true }]) {
        assert.equal(validate({ ...report, ...patch }), false, JSON.stringify(patch));
    }
    for (const field of Object.keys(report)) {
        const incomplete = { ...healthyReport };
        delete incomplete[field];
        assert.equal(validate(incomplete), false, field);
    }
    for (const field of ["id", "status", "remedy"]) {
        const incomplete = { ...node };
        delete incomplete[field];
        assert.equal(validate({ ...report, healthy: true, checks: [incomplete] }), false, field);
    }
});

test("a doctor report is healthy exactly when every check passed", () => {
    const validate = new Ajv().compile(JSON.parse(schemaText("doctor")));
    const node = { id: "node", status: "passed", remedy: "" };
    const tool = { id: "vips", status: "passed", remedy: "" };
    const failed = { id: "destination", status: "failed", remedy: "Choose a readable destination." };
    const unconfirmed = { id: "probe-scratch", status: "unconfirmed", remedy: "Check temporary storage." };
    for (const [checks, healthy] of [[[node], true], [[node, tool], true], [[node, failed], false], [[unconfirmed, node], false]]) {
        const report = { schemaVersion: 1, scope: "conversion", healthy, checks };
        assert.equal(validate(report), true, JSON.stringify(report));
        assert.equal(validate({ ...report, healthy: !healthy }), false, JSON.stringify(report));
    }
});

const REENCODED_PAGE = {
    sourceIndex: 0,
    placement: { pageWidth: 595.28, pageHeight: 841.89, width: 595.28, height: 420.94, left: 0, bottom: 210.47 },
    width: 1600, height: 1131, depth: 8, colorSpace: "ICCBased-sRGB",
    effectivePpi: { horizontal: 193.52, vertical: 193.45 }, rasterBudgetLimited: false,
    samplingBounds: { width: 1600, height: 1131 }, oneSampleFloor: { horizontal: false, vertical: false },
    treatment: {
        embedding: "re-encoded", interpretation: "srgb", colorOperation: "icc-to-srgb", format: "HEIF",
        decoderLayout: "srgb", decoderSampleFormat: "uchar", iccReportedByDecoder: false, pngSignal: null,
        quality: 82, metadata: { exif: "unknown", xmp: "unknown", comment: "unknown", iptc: "unknown", gps: "unknown" },
        crop: { left: 0, top: 0, width: 1600, height: 1131 },
        heifContainer: { state: "declared", primary: 1, signals: [{ kind: "nclx", primaries: 1, transfer: 13, matrix: 6, fullRange: true }] },
        heifCodecSignal: "unexamined", heifDecoder: { "cicp-colour-primaries": "1", "heif-primary": "1" }
    }
};

function conversionWithEvidence(page) {
    return { ...ENVELOPE, operation: "convert", state: "complete", destination: DESTINATION, settings: SETTINGS,
        documents: [{ ...saved(), pageFacts: [page] }] };
}

test("confirmed receipts describe geometry and preserve the supported page evidence", () => {
    const page = REENCODED_PAGE;
    assertReceipt(conversionWithEvidence(page));
    for (const colorSpace of ["DeviceGray", "DeviceRGB", "ICCBased-gray-sRGB"]) {
        assertReceipt(conversionWithEvidence({ ...page, colorSpace, treatment: null }));
    }
    const jpegTreatment = {
        embedding: "unchanged-primary-jpeg", interpretation: "srgb", colorOperation: null, format: "JPEG",
        decoderLayout: "srgb", decoderSampleFormat: "uchar", iccReportedByDecoder: null, pngSignal: null,
        metadata: { exif: "byte-equal", xmp: "absent", comment: "byte-equal", iptc: "unknown", gps: "unknown" }
    };
    assertReceipt(conversionWithEvidence({ ...page, treatment: jpegTreatment }));
    assertReceipt(conversionWithEvidence({ ...page, treatment: { ...jpegTreatment, embedding: "re-encoded",
        metadata: { ...jpegTreatment.metadata, exif: "removed" } } }));
    for (const patch of [{ colorSpace: "Display P3" }, { treatment: 1 }, { treatment: {} },
        { placement: { ...page.placement, width: "595.28" } }, { effectivePpi: { ...page.effectivePpi, vertical: "193.45" } },
        { oneSampleFloor: { horizontal: 0, vertical: false } }, { samplingBounds: { width: -1, height: 1131 } }]) {
        assert.throws(() => assertReceipt(conversionWithEvidence({ ...page, ...patch })), undefined, JSON.stringify(patch));
    }
    for (const patch of [{ embedding: "passthrough" }, { iccReportedByDecoder: "false" }, { colorOperation: 1 },
        { crop: { left: 0, top: 0, width: -1, height: 1131 } }, { metadata: { ...page.treatment.metadata, gps: "removed" } },
        { metadata: { ...page.treatment.metadata, exif: "preserved" } }]) {
        assert.throws(() => assertReceipt(conversionWithEvidence({ ...page, treatment: { ...page.treatment, ...patch } })),
            undefined, JSON.stringify(patch));
    }
    for (const field of Object.keys(jpegTreatment)) {
        const treatment = { ...page.treatment };
        delete treatment[field];
        assert.throws(() => assertReceipt(conversionWithEvidence({ ...page, treatment })), undefined, field);
    }
    const receipt = conversionWithEvidence(page);
    const failed = { ...receipt.documents[0], state: "failed", pages: 0 };
    delete failed.output;
    assert.throws(() => assertReceipt({ ...receipt, state: "incomplete", documents: [failed] }));
});

test("HEIF evidence distinguishes an observed signal from an unexamined one", () => {
    const page = REENCODED_PAGE;
    const { treatment } = page;
    const withTreatment = (patch) => conversionWithEvidence({ ...page, treatment: { ...treatment, ...patch } });
    for (const heifContainer of [{ state: "declared", primary: 1, signals: [{ kind: "icc" }, { kind: "unrecognized" }] },
        { state: "absent", primary: 1, signals: [] }, { state: "unexamined" }]) {
        assertReceipt(withTreatment({ heifContainer, heifDecoder: null }));
    }
    assertReceipt(withTreatment({ heifDecoder: {} }));
    for (const patch of [
        { heifContainer: {} }, { heifContainer: { state: "unknown" } }, { heifCodecSignal: "declared" },
        { heifContainer: { state: "declared", signals: [{ kind: "unknown" }] } },
        { heifContainer: { state: "declared", signals: [{ kind: "nclx" }] } },
        { heifDecoder: { "cicp-colour-primaries": 1 } }, { heifDecoder: { unknown: "1" } }
    ]) {
        assert.throws(() => assertReceipt(withTreatment(patch)), undefined, JSON.stringify(patch));
    }
});
