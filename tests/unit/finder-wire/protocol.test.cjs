"use strict";
const { besideSources, pageSettings } = require("../../../src/core/conversion-request.js");
const { MINIMUM_NODE_VERSION } = require("../../../src/core/product.js");
const { inspectModule } = require("../ports/inspect-module.cjs");
const test = require("node:test");
const assert = require("node:assert/strict");

const settings = { mode: "combined" };
const { DEFAULT_SETTINGS } = require("../../../src/core/settings.js");

const loaded = {};
test.before(() => {
    Object.assign(loaded,
        require("../../../src/finder-wire/protocol.js"),
        inspectModule(require.resolve("../../../src/finder-wire/protocol.js"), ["validateMessage"]));
});
const evidence = { duplicates: [], skipped: [] };
const context = { ...evidence, count: 1, selectedFolders: 0, previews: { combined: { pages: 1, documents: 1, folders: ["/photos"] }, separate: { pages: 1, documents: 1, folders: ["/photos"] } }, rejected: [] };
const issue = { code: "tool-missing", stage: "setup", params: {}, message: "A required tool is missing.", diagnostic: { stack: "private", detail: true } };
const receipt = { ...evidence, settings: null, state: "setup-failed", documents: [], rejected: [], issues: [issue], diagnostics: [] };
const client = [
    { type: "start", inputItems: ["/photos/one.png"], toolPaths: { vips: "/my tools/vips", vipsheader: "/bin/vipsheader" } },
    { type: "continue" }, { type: "cancel" }, { type: "settings", values: pageSettings(settings), destination: besideSources(settings.mode) }, { type: "stop" }
];
const engine = [
    { type: "hello", version: "4.0.0", runtime: "26.13.1", identity: "paired" },
    { type: "progress", phase: "progressPreparing", images: 2, done: 0, total: 2 },
    { type: "progress", phase: "progressPreparing", images: 2, done: 1, total: 2, detail: { index: 1, total: 2, name: "one.png" } },
    { type: "review", context: { ...context, diagnostics: [] } },
    { type: "settings-needed", context }, { type: "settings-invalid", issues: [issue] },
    { type: "outcome", receipt }, { type: "outcome", receipt: { ...receipt, elapsedMs: 1000 } }
];

test("settings reject arrays and do not accept grouping inside page settings", () => {
    const destination = { kind: "beside-sources", mode: "combined" };
    for (const values of [{ mode: "combined" }, [], "quality", true]) {
        assert.throws(() => loaded.encodeMessage("client", { type: "settings", values, destination }), /fields are invalid/u);
    }
    assert.throws(() => loaded.encodeMessage("client", { type: "start", inputItems: [], toolPaths: [] }), /fields are invalid/u);
});

test("each declared message is accepted only from its sender", () => {
    for (const [side, opposite, messages] of [["client", "engine", client], ["engine", "client", engine]]) {
        for (const value of messages) {
            assert.equal(loaded.validateMessage(side, value), value);
            assert.throws(() => loaded.validateMessage(opposite, value), /message type is invalid/u);
            assert.throws(() => loaded.validateMessage(side, { ...value, extra: 7 }), /message fields are invalid/u);
        }
    }
    assert.throws(() => loaded.validateMessage("unknown", { type: "stop" }), /message type is invalid/u);
    for (const value of [null, [], 12, {}, { type: ["stop"] }, { type: "constructor" }]) {
        assert.throws(() => loaded.validateMessage("client", value), /message type is invalid/u);
    }
});

test("required and optional wire values are separately validated", () => {
    for (const value of [{ type: "start" }, { type: "start", inputItems: [] },
        { type: "start", inputItems: {}, toolPaths: {} }, { type: "start", inputItems: [true], toolPaths: {} },
        { type: "start", inputItems: [], toolPaths: { node: "/bin/node" } },
        { type: "start", inputItems: [], toolPaths: { pdfcpu: "/bin/pdfcpu" } },
        { type: "start", inputItems: [], toolPaths: { vipsheader: 2 } },
        { type: "settings", values: null }, { type: "settings", values: [] }, { type: "settings", values: 6 }]) {
        assert.throws(() => loaded.validateMessage("client", value), /message fields are invalid/u);
    }
    for (const value of [
        { type: "hello", version: "4" }, { type: "hello", version: 4, runtime: "26.13.1", identity: "paired" },
        { type: "progress", phase: null }, { type: "progress", done: -1, total: 2 },
        { type: "progress", done: 0, total: 2.5 }, { type: "progress", done: 1, total: 2, current: false },
        { type: "review", context: { ...context, folders: [2] } }, { type: "review", context: { ...context, diagnostics: false } },
        { type: "settings-needed", context: null }, { type: "settings-invalid", issues: ["bad"] },
        { type: "outcome", receipt: [] }, { type: "outcome", receipt: { ...receipt, state: "unknown" } },
        { type: "outcome", receipt: { ...receipt, elapsed: 16 } }
    ]) {
        assert.throws(() => loaded.validateMessage("engine", value), /message fields are invalid/u);
    }
});


test("UTF-8 JSON lines preserve input text and omit receipt stack fields at every depth", () => {
    const selection = { type: "start", inputItems: ["A é.png", "a\nb.png", "🧪.png"], toolPaths: {} };
    const encoded = loaded.encodeMessage("client", selection);
    assert.ok(encoded.endsWith("\n"));
    assert.equal(encoded.split("\n").length, 2);
    assert.deepEqual(loaded.decodeMessage("client", encoded), selection);
    const event = { type: "outcome", receipt };
    const decoded = loaded.decodeMessage("engine", loaded.encodeMessage("engine", event));
    assert.deepEqual(decoded.receipt.issues[0].diagnostic, { detail: true });
    assert.equal(event.receipt.issues[0].diagnostic.stack, "private");
    assert.throws(() => loaded.decodeMessage("client", "{"), /^Error: The engine message is not valid JSON\.$/u);
});

test("the client refuses a mismatched engine version or runtime before starting", () => {
    const hello = { type: "hello", version: "4.0.0", runtime: MINIMUM_NODE_VERSION, identity: "paired" };
    assert.doesNotThrow(() => loaded.requireHello(hello, "4.0.0", "paired"));
    for (const mismatch of [null, { type: "phase" }, { ...hello, version: "3.0.0" }, { ...hello, runtime: "26.0.0" }, { ...hello, identity: "another" }]) {
        assert.throws(() => loaded.requireHello(mismatch, "4.0.0", "paired"), /expected version/u);
    }
});

test("outcomes and review contexts reject malformed nested records", () => {
    const saved = { state: "saved", sources: ["/photo.png"], target: { kind: "automatic", path: "/photo.pdf" }, embeddedSourceMetadata: 1, output: "/photo.pdf", pages: 1, issues: [], fatal: false, diagnostics: [] };
    const recovered = { state: "recovered", sources: ["/photo.png"], target: { kind: "automatic", path: "/photo.pdf" }, embeddedSourceMetadata: 0, recovery: "/home/Downloads/photo.pdf", pages: 1, issues: [issue] };
    const failed = { state: "failed", sources: ["/photo.png"], target: { kind: "automatic", path: "/photo.pdf" }, embeddedSourceMetadata: 0, pages: 0, issues: [issue] };
    const refused = { path: "/notes.pdf", code: "unsupported-format", stage: "selection", name: "notes.pdf", reason: "Unsupported.", diagnostic: {} };
    const asOutcome = (documents) => ({ type: "outcome", receipt: { ...receipt, settings: DEFAULT_SETTINGS, state: "incomplete", documents, rejected: [refused] } });
    assert.doesNotThrow(() => loaded.validateMessage("engine", asOutcome([saved, recovered, failed])));
    assert.doesNotThrow(() => loaded.validateMessage("engine", { type: "review", context: { ...context, rejected: [refused] } }));
    for (const record of [
        { ...saved, output: undefined }, { ...saved, recovery: "/elsewhere.pdf" }, { ...saved, fatal: "yes" },
        { ...saved, sources: [false] }, { ...saved, sources: [] }, { ...saved, target: { kind: "automatic", path: "" } },
        { ...saved, pages: 0 }, { ...recovered, pages: 0 }, { ...recovered, recovery: "" }, { ...saved, output: "" }, { ...saved, pages: -1 }, { ...saved, state: "validated" },
        { ...failed, issues: [{ ...issue, params: null }] }, { ...recovered, state: "failed" },
        { ...saved, embeddedSourceMetadata: 2 }, { ...saved, embeddedSourceMetadata: -1 },
        { ...failed, pages: 1, embeddedSourceMetadata: 1 },
        { ...saved, target: { kind: "other", path: "/photo.pdf" } },
        ...[null, true]
    ]) { assert.throws(() => loaded.validateMessage("engine", asOutcome([record])), /message fields are invalid/u); }
    assert.throws(() => loaded.validateMessage("engine", { type: "review", context: { ...context, rejected: [{ ...refused, reason: false }] } }), /message fields are invalid/u);
    assert.throws(() => loaded.validateMessage("engine", { type: "settings-invalid", issues: [{}] }), /message fields are invalid/u);
});

test("Finder review accepts each declared refusal code and refuses an undeclared one", () => {
    const { REFUSAL_CODES } = require("../../../src/core/refusal-codes.js");
    const refusal = { stage: "inspection", path: "/photo.jpg", name: "photo.jpg", reason: "Source refused." };
    const review = (rejected) => ({ type: "review", context: { ...context, rejected } });
    assert.doesNotThrow(() => loaded.validateMessage("engine", review(REFUSAL_CODES.map((code) => ({ ...refusal, code })))));
    assert.throws(() => loaded.validateMessage("engine", review([{ ...refusal, code: "undeclared" }])), /fields are invalid/u);
});

test("a line that is not JSON is refused in the catalog's words", () => {
    // Found by the fuzz gate: JSON.parse's own SyntaxError used to escape.
    const { message } = require("../../../src/core/messages.js");
    for (const line of ["{\"type\":", "", "not json"]) {
        assert.throws(() => loaded.decodeMessage("engine", line), (error) => error.message === message("engineMessageNotJson"));
    }
});

test("every list entry, every document state and the output rule are checked", () => {
    assert.throws(() => loaded.decodeMessage("client", JSON.stringify({ type: "start", inputItems: ["/a.png", 5], toolPaths: {} })), /fields are invalid/u);
    const outcome = (documents) => JSON.stringify({ type: "outcome", receipt: { ...evidence, settings: DEFAULT_SETTINGS, state: "incomplete", documents, rejected: [], issues: [], diagnostics: [] } });
    const document = (state, extra = {}) => ({ state, sources: ["/a.png"], target: { kind: "automatic", path: "/a.pdf" }, embeddedSourceMetadata: 0, pages: 1, issues: [], ...extra });
    for (const state of ["failed", "canceled", "not-started"]) { assert.equal(loaded.decodeMessage("engine", outcome([document(state)])).type, "outcome"); }
    assert.equal(loaded.decodeMessage("engine", outcome([document("saved", { output: "/a.pdf" })])).type, "outcome");
    assert.throws(() => loaded.decodeMessage("engine", outcome([document("saved")])), /fields are invalid/u);
    assert.throws(() => loaded.decodeMessage("engine", outcome([document("failed", { output: "/a.pdf" })])), /fields are invalid/u);
});

test("a selection preview carries complete paths and counts for both modes", () => {
    for (const previews of [null, {}, { combined: context.previews.combined },
        { ...context.previews, separate: { ...context.previews.separate, documents: -1 } },
        { ...context.previews, combined: { ...context.previews.combined, folders: [true] } }]) {
        assert.throws(() => loaded.validateMessage("engine", { type: "review", context: { ...context, previews } }),
            /message fields are invalid/u);
    }
});

test("progress distinguishes image detail, operation counts and malformed mixtures", () => {
    const event = { type: "progress", phase: "progressCheckingImages", done: 1, total: 3, images: 3 };
    for (const detail of [{ done: 1, total: 3 }, { index: 1, total: 3, name: "photo.png" }]) {
        assert.deepEqual(loaded.decodeMessage("engine", loaded.encodeMessage("engine", { ...event, detail })), { ...event, detail });
    }
    for (const detail of [{}, { done: 1 }, { done: 1, total: 3, name: "extra" },
        { index: 1, total: -1, name: "bad" }, { index: 1, total: 3, name: 99 }]) {
        assert.throws(() => loaded.validateMessage("engine", { ...event, detail }), /message fields are invalid/u);
    }
});

test("acceptance is an engine-only frame with complete valid settings", () => {
    const accepted = { type: "settings-accepted", values: DEFAULT_SETTINGS };
    assert.deepEqual(loaded.decodeMessage("engine", loaded.encodeMessage("engine", accepted)), accepted);
    assert.throws(() => loaded.validateMessage("client", accepted), /message type is invalid/u);
    assert.throws(() => loaded.validateMessage("engine", { ...accepted, values: { ...DEFAULT_SETTINGS, quality: 101 } }),
        /message fields are invalid/u);
    assert.throws(() => loaded.validateMessage("engine", { ...accepted, values: { ...DEFAULT_SETTINGS, background: "ffffff" } }),
        /message fields are invalid/u);
});

test("Finder preview validates exact destination drafts and ordered engine intent", () => {
    const submission = { type: "settings", values: pageSettings(DEFAULT_SETTINGS), destination: { kind: "file", folder: "/out", filename: "annex.pdf" } };
    assert.deepEqual(loaded.decodeMessage("client", loaded.encodeMessage("client", submission)), submission);
    for (const destination of [{ kind: "remote", path: "/out" }, { kind: "file" }, { kind: "beside-sources", path: "/out" }]) {
        assert.throws(() => loaded.encodeMessage("client", { ...submission, destination }), /fields/u);
    }
    const plan = { settings: DEFAULT_SETTINGS, destination: { kind: "file", path: "/out/annex.pdf" },
        documents: [{ sources: ["/in/b.png", "/in/a.png"], target: { kind: "exact-file", path: "/out/annex.pdf", occupancy: "available", claimHint: "exclusive-create-expected" } }] };
    const preview = { type: "preview", previewId: 1, plan, issues: [] };
    assert.deepEqual(loaded.decodeMessage("engine", loaded.encodeMessage("engine", preview)), preview);
    const limited = { ...preview, plan: { ...plan, rasterBudgetLimitedPages: 1 } };
    assert.deepEqual(loaded.decodeMessage("engine", loaded.encodeMessage("engine", limited)), limited);
    const warning = { ...preview, diagnostics: [{ code: "provisional-output-occupied", stage: "planning", params: { path: "/out/annex.pdf" }, message: "Occupied." }] };
    assert.deepEqual(loaded.decodeMessage("engine", loaded.encodeMessage("engine", warning)), warning);
    const failure = { code: "publication", stage: "publication", params: { filesystem: "read-only" }, message: "Read-only volume." };
    assert.deepEqual(loaded.decodeMessage("engine", loaded.encodeMessage("engine", { ...preview, issues: [failure] })).issues, [failure]);
    assert.throws(() => loaded.encodeMessage("engine", { ...preview, issues: [{ ...failure, params: { filesystem: "fake" } }] }), /fields/u);
    assert.throws(() => loaded.encodeMessage("engine", { ...preview, diagnostics: [{}] }), /fields/u);
    assert.throws(() => loaded.encodeMessage("engine", { ...preview, plan: { ...plan, documents: [{}] } }), /fields/u);
    const [entry] = plan.documents;
    for (const change of [{ kind: "automatic" }, { path: "/out/misleading.pdf" }, { occupancy: "observed" }, { claimHint: "atomic" }]) {
        assert.throws(() => loaded.encodeMessage("engine", { ...preview, plan: { ...plan,
            documents: [{ ...entry, target: { ...entry.target, ...change } }] } }), /fields/u);
    }
});

test("the paired protocol accepts both placement choices and refuses a single bad entry in a valid preview", () => {
    const submission = { type: "settings", values: pageSettings(DEFAULT_SETTINGS), destination: besideSources() };
    for (const destination of [besideSources(), { kind: "directory", path: "/out" }]) {
        assert.deepEqual(loaded.decodeMessage("client", loaded.encodeMessage("client", { ...submission, destination })).destination, destination);
    }
    for (const destination of [null, {}, { kind: "", path: "/out" }, { kind: "directory", path: 4 }]) {
        assert.throws(() => loaded.encodeMessage("client", { ...submission, destination }), /fields are invalid/u);
    }
    const entry = { sources: ["/in/a.png"], target: { kind: "automatic", path: "/out/a.pdf", occupancy: "occupied" } };
    const plan = { settings: DEFAULT_SETTINGS, destination: { kind: "beside-sources", mode: "combined" },
        documents: [entry] };
    for (const changes of [{ duplicates: null }, { skipped: [] },
        { documents: [entry, { ...entry, sources: [false] }] }]) {
        assert.throws(() => loaded.encodeMessage("engine", { type: "preview", previewId: 1, issues: [], plan: { ...plan, ...changes } }), /fields are invalid/u);
    }
});

test("selection evidence is closed and confirmed receipts require canonical settings", () => {
    const duplicate = { path: "/in/b.png", admitted: "/in/a.png", kind: "image" };
    const skip = { path: "/in/.quiet.png", code: "hidden" };
    const selection = { duplicates: [duplicate], skipped: [skip] };
    const saved = { state: "saved", sources: ["/in/a.png"], target: { kind: "automatic", path: "/out/a.pdf" }, embeddedSourceMetadata: 0, output: "/out/a.pdf", pages: 1, issues: [] };
    const recovered = { state: "recovered", sources: ["/in/a.png"], target: { kind: "automatic", path: "/out/a.pdf" }, embeddedSourceMetadata: 0, recovery: "/work/a.pdf", pages: 1, issues: [] };
    const reviewed = { type: "review", context: { ...context, ...selection } };
    const outcome = { type: "outcome", receipt: { ...receipt, ...selection, state: "incomplete", documents: [saved, recovered], settings: DEFAULT_SETTINGS, issues: [] } };
    assert.deepEqual(loaded.decodeMessage("engine", loaded.encodeMessage("engine", reviewed)).context.skipped, [skip]);
    assert.deepEqual(loaded.decodeMessage("engine", loaded.encodeMessage("engine", outcome)).receipt, outcome.receipt);
    for (const patch of [
        { duplicates: [duplicate, { path: "/in/unknown.png" }] }, { duplicates: false },
        { duplicates: [{ ...duplicate, kind: "other" }] }, { duplicates: [{ path: duplicate.path, admitted: duplicate.admitted }] },
        { skipped: [skip, { ...skip, code: "unclassified" }] }, { skipped: false },
        { skipped: [{ ...skip, unexpected: true }] }, { settings: null }, { settings: { ...DEFAULT_SETTINGS, background: "ffffff" } }
    ]) {
        assert.throws(() => loaded.encodeMessage("engine", { ...outcome, receipt: { ...outcome.receipt, ...patch } }), /fields are invalid/u);
    }
    const failed = { state: "failed", sources: ["/in/a.png"], target: { kind: "automatic", path: "/out/a.pdf" }, embeddedSourceMetadata: 0, pages: 0, issues: [] };
    assert.equal(loaded.decodeMessage("engine", loaded.encodeMessage("engine", {
        ...outcome, receipt: { ...receipt, state: "incomplete", documents: [failed] }
    })).receipt.settings, null);
    for (const [documents, state] of [[[saved], "incomplete"], [[recovered], "incomplete"], [[], "complete"], [[failed], "complete"], [[{ ...saved, issues: [issue] }], "complete"]]) {
        assert.throws(() => loaded.encodeMessage("engine", { ...outcome, receipt: { ...receipt, documents, state } }), /fields are invalid/u);
    }
});

test("a complete outcome is supported by clean saved records and effective settings", () => {
    const saved = { state: "saved", sources: ["/a.png"], target: { kind: "automatic", path: "/a.pdf" }, embeddedSourceMetadata: 0, output: "/a.pdf", pages: 1, issues: [] };
    const complete = { ...receipt, state: "complete", documents: [saved], issues: [], settings: DEFAULT_SETTINGS };
    assert.deepEqual(loaded.decodeMessage("engine", loaded.encodeMessage("engine", { type: "outcome", receipt: complete })).receipt, complete);
    for (const changes of [{ issues: [issue] }, { documents: [] }, { documents: [{ ...saved, target: undefined }] }]) {
        assert.throws(() => loaded.encodeMessage("engine", { type: "outcome", receipt: { ...complete, ...changes } }), /fields are invalid/u);
    }
    assert.throws(() => loaded.encodeMessage("engine", { type: "outcome", receipt: { ...complete, settings: null } }), /fields are invalid/u);
    for (const output of ["photo.pdf", "folder/photo.pdf", "file:///photo.pdf", "\0/photo.pdf", false]) {
        assert.throws(() => loaded.encodeMessage("engine", { type: "outcome", receipt: { ...complete, documents: [{ ...saved, output }] } }),
            /fields are invalid/u);
    }
    assert.throws(() => loaded.encodeMessage("engine", { type: "outcome", receipt: { ...complete, documents: [{ ...saved, sources: ["/a.png", ""] }] } }),
        /fields are invalid/u);
});

test("a single malformed preview target or receipt detail refuses the whole packet", () => {
    const good = { sources: ["/in/a.png"], target: { kind: "automatic", path: "/out/a.pdf", occupancy: "available" } };
    const bad = { ...good, target: { ...good.target, kind: "exact-directory" } };
    const plan = { settings: DEFAULT_SETTINGS, destination: { kind: "beside-sources", mode: "combined" }, documents: [good, bad] };
    assert.throws(() => loaded.encodeMessage("engine", { type: "preview", previewId: 1, issues: [], plan }), /fields are invalid/u);
    for (const entry of [null, { field: "sources", value: null, index: 0 },
        { field: "constructor", value: {} }, { field: "diagnostics", value: {}, index: -1 }]) {
        assert.throws(() => loaded.encodeMessage("engine", { type: "outcome-entry", entry }), /fields are invalid/u);
    }
    assert.throws(() => loaded.encodeMessage("engine", { type: "settings-invalid", issues: [] }), /fields are invalid/u);
});

test("the Finder wire accepts each tool-check cause and rejects an unknown one", () => {
    const outcome = (cause) => ({ type: "outcome", receipt: {
        ...receipt, issues: [{ ...issue, params: { name: "vips", cause } }]
    } });
    for (const cause of ["missing", "not-executable", "timed-out", "unrecognized-output", "too-old", "failed"]) {
        const event = outcome(cause);
        assert.equal(loaded.validateMessage("engine", event), event);
    }
    assert.throws(() => loaded.validateMessage("engine", outcome("other")), /message fields are invalid/u);
});
