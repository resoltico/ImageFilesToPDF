"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");
const fc = require("fast-check");
const { message } = require("../../../src/core/messages.js");
const loaded = {};
test.before(() => {
    Object.assign(loaded, require("../../../src/finder-wire/protocol.js"));
});

const PROTOCOL_REFUSALS = new Set(["engineMessageNotJson", "engineMessageTypeInvalid", "engineMessageFieldsInvalid"].map((id) => message(id)));
const LINE = fc.oneof(fc.string({ unit: "binary" }), fc.json(), fc.jsonValue().map((value) => JSON.stringify({ type: "progress", ...Object(value) })));

test("a protocol line decodes or is refused in the catalog's words", async () => {
    await fc.assert(fc.property(fc.constantFrom("client", "engine"), LINE, (sender, line) => {
        try {
            const decoded = loaded.decodeMessage(sender, line);
            assert.equal(typeof decoded.type, "string");
        } catch (error) {
            assert.ok(PROTOCOL_REFUSALS.has(error.message), `undeclared refusal: ${error.message}`);
        }
    }));
});

test("a declared message survives encoding and decoding unchanged", async () => {
    const progress = fc.record({ type: fc.constant("progress"), phase: fc.constant("progressPreparing"), images: fc.nat(), done: fc.nat(), total: fc.nat() }, { requiredKeys: ["type", "phase", "images", "done", "total"], noNullPrototype: true })
        .chain((base) => fc.option(fc.string({ unit: "binary" }), { nil: undefined }).map((current) => (current === undefined ? base : { ...base, detail: { index: 1, total: 1, name: current } })));
    await fc.assert(fc.property(progress, (event) => {
        assert.deepEqual(loaded.decodeMessage("engine", loaded.encodeMessage("engine", event).trimEnd()), event);
    }));
});
