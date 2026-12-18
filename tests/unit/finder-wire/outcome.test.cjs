"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");
const { DEFAULT_SETTINGS } = require("../../../src/core/settings.js");
const { FRAME_BYTES } = require("../../../src/finder-wire/frame-size.js");
const { engineFrames } = require("../../../src/finder-wire/frames.js");
const loaded = {};
test.before(() => {
    Object.assign(loaded, require("../../../src/finder-wire/outcome.js"));
});

const start = { type: "outcome-start", state: "incomplete", count: 1, settings: DEFAULT_SETTINGS };
const card = { type: "outcome-document", sources: 2, document: {
    state: "saved", output: "/saved.pdf", target: { kind: "automatic", path: "/saved.pdf" }, embeddedSourceMetadata: 0, sources: ["/a.png"], pages: 2, issues: []
} };
const end = { type: "outcome-end", diagnosticsOmitted: false };
const packet = (entry) => ({ type: "outcome-entry", entry });
const inject = (reader, value) => reader.accept(JSON.stringify(value));

test("an early end, foreign document index or excess source cannot acknowledge missing or mislabeled evidence", () => {
    const source = packet({ field: "sources", index: 0, value: "/b.png" });
    for (const events of [[card], [start, end], [start, card, end], [start, card, card],
        [start, card, packet({ ...source.entry, index: 1 })], [start, card, source, source]]) {
        const reader = loaded.engineEventReader();
        assert.throws(() => events.forEach((value) => inject(reader, value)), /order/u);
    }
    const reader = loaded.engineEventReader();
    for (const event of [start, card, source]) { assert.equal(inject(reader, event), null); }
    assert.deepEqual(inject(reader, end).receipt.documents[0].sources, ["/a.png", "/b.png"]);
    assert.equal(reader.incomplete, false);
});

test("receiver budgets untrusted diagnostics independently and preserves valid compact details", () => {
    const reader = loaded.engineEventReader();
    for (const event of [{ ...start, count: 0 }, packet({ field: "diagnostics", value: { text: "x".repeat(262145) } }),
        packet({ field: "diagnostics", value: Array.from({ length: 33 }).reduce((nested) => ({ nested }), {}) }),
        packet({ field: "diagnostics", value: { code: "compact", message: "Short.", stack: "private" } })]) {
        assert.equal(inject(reader, event), null);
    }
    assert.deepEqual(reader.partial().diagnostics.map(({ code }) => code), ["compact", "finder-diagnostics-omitted"]);
    assert.deepEqual(inject(reader, end).receipt.diagnostics[0], { code: "compact", message: "Short." });
});

test("split control events reassemble and malformed receipt details are refused", () => {
    const reader = loaded.engineEventReader();
    const hello = { type: "hello", version: "6.0.0", runtime: "26.13.1", identity: "🧪".repeat(FRAME_BYTES / 2) };
    const { first, remaining } = engineFrames(`${JSON.stringify(hello)}\n`);
    const frames = [first, ...remaining];
    assert.ok(frames.length > 1);
    for (const frame of frames.slice(0, -1)) { assert.equal(reader.accept(frame.slice(0, -1)), null); }
    assert.deepEqual(reader.accept(frames.at(-1).slice(0, -1)), hello);
    inject(reader, start);
    inject(reader, card);
    assert.throws(() => inject(reader, packet({ field: "sources", index: 0 })), /fields are invalid/u);
    assert.throws(() => inject(reader, { type: "hello", version: "6.0.0", runtime: "26.13.1", identity: "peer" }), /order/u);
    assert.equal(reader.partial().documents[0].output, "/saved.pdf");
});

test("document headers cannot publish a card with details or without effective settings", () => {
    const issue = { code: "sample", stage: "cleanup", params: {}, message: "Sample." };
    for (const [opening, change] of [[start, { sources: ["/a.png", "/b.png"] }], [start, { issues: [issue] }],
        [start, { diagnostics: [{ code: "detail" }] }], [{ ...start, settings: null }, {}]]) {
        const reader = loaded.engineEventReader();
        inject(reader, opening);
        assert.throws(() => inject(reader, { ...card, document: { ...card.document, ...change } }), /order/u);
        assert.deepEqual(reader.partial().documents, []);
    }
});

test("interrupted streams retain confirmed cards only and refuse detail before all cards", () => {
    const reader = loaded.engineEventReader();
    inject(reader, { ...start, count: 3 });
    inject(reader, { ...card, sources: 1, document: { state: "failed", pages: 0, target: { kind: "automatic", path: "/before.pdf" }, embeddedSourceMetadata: 0, sources: ["/before.png"], issues: [] } });
    inject(reader, card);
    assert.throws(() => inject(reader, packet({ index: 1, field: "sources", value: "/b.png" })), /order/u);
    assert.deepEqual(reader.partial().documents, [card.document]);
    assert.equal(reader.incomplete, true);
});

test("the diagnostic budget admits exact size and depth limits and marks omissions", () => {
    const diagnostic = (value) => packet({ field: "diagnostics", value });
    const depth = (levels) => Array.from({ length: levels - 1 }).reduce((nested) => ({ nested }), {});
    for (const [included, refused] of [[{ text: "x".repeat(262139) }, { code: "over" }], [depth(32), depth(33)]]) {
        const reader = loaded.engineEventReader();
        inject(reader, { ...start, count: 0 });
        inject(reader, diagnostic(included));
        inject(reader, diagnostic(refused));
        const { receipt } = inject(reader, end);
        assert.equal(receipt.diagnostics.length, 2);
        assert.deepEqual(receipt.diagnostics[0], included);
        assert.equal(receipt.diagnostics[1].code, "finder-diagnostics-omitted");
    }
});

test("the terminal stream restores document details without overwriting confirmed facts", () => {
    const diagnostic = { code: "detail", message: "An owned file was retained." };
    const issue = { code: "cleanup", stage: "cleanup", params: {}, message: "Cleanup failed.", diagnostic };
    const document = { ...card.document, sources: ["/a.png", "/b.png"], issues: [issue],
        diagnostics: [diagnostic, diagnostic, diagnostic] };
    const destination = { kind: "beside-sources", mode: "combined" };
    const receipt = { state: "incomplete", settings: DEFAULT_SETTINGS, elapsedMs: 43, reviewed: true, destination, documents: [document],
        duplicates: [], skipped: [], rejected: [], issues: [issue], diagnostics: [diagnostic] };
    const { first, remaining } = loaded.outcomePackets({ type: "outcome", receipt });
    const packets = [first, ...remaining];
    assert.deepEqual(packets.slice(0, 2), [{ ...start, elapsedMs: 43, reviewed: true, destination },
        { ...card, document: { ...card.document, diagnostics: [] } }]);
    assert.deepEqual(packets.at(-1), end);
    const reader = loaded.engineEventReader();
    for (const value of packets.slice(0, -1)) { inject(reader, value); }
    assert.deepEqual(inject(reader, end).receipt, receipt);
});

test("a document detail cannot declare a new collection or restart a finished run", () => {
    const reader = loaded.engineEventReader();
    inject(reader, start);
    inject(reader, card);
    const diagnostic = packet({ field: "diagnostics", index: 0, value: {} });
    assert.throws(() => inject(reader, diagnostic), /order/u);
    inject(reader, packet({ field: "sources", index: 0, value: "/b.png" }));
    assert.throws(() => inject(reader, start), /order/u);
    assert.equal(reader.partial().documents[0].output, "/saved.pdf");
});

test("oversized technical details are omitted on the wire and in an independently forged inbound packet", () => {
    const diagnostic = { text: "x".repeat(262145) };
    const issue = { code: "cleanup", stage: "cleanup", params: {}, message: "Cleanup failed.", diagnostic };
    const document = { ...card.document, diagnostics: [], issues: [issue], sources: ["/a.png", "/b.png"] };
    const receipt = { state: "incomplete", settings: DEFAULT_SETTINGS, documents: [document],
        duplicates: [], skipped: [], rejected: [], issues: [], diagnostics: [] };
    const { first, remaining } = loaded.outcomePackets({ type: "outcome", receipt });
    const packets = [first, ...remaining];
    const issueEntry = packets.find((value) => value.entry?.field === "issues");
    assert.equal(Object.hasOwn(issueEntry.entry.value, "diagnostic"), false);
    assert.equal(packets.at(-1).diagnosticsOmitted, true);
    const reader = loaded.engineEventReader();
    for (const value of packets.slice(0, -1)) { inject(reader, value); }
    inject(reader, packet({ field: "diagnostics", index: 0, value: diagnostic }));
    const restored = inject(reader, end).receipt;
    assert.deepEqual(restored.documents[0].diagnostics, []);
    assert.equal(restored.diagnostics[0].code, "finder-diagnostics-omitted");
});
