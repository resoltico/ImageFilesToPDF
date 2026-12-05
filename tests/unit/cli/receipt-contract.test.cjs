"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");

function stream({ fail = false } = {}) {
    return {
        text: "",
        once: () => undefined,
        write(text, done) {
            if (fail) { done(new Error("injected closed stream")); }
            else { this.text += text; done(); }
        }
    };
}

const original = "/case/photo\n\u001b\u202e.pdf";
const saved = { state: "saved", sources: ["/case/photo.png"], target: { kind: "exact-file", path: original }, embeddedSourceMetadata: 0, output: original, pages: 1, issues: [] };

test("the machine result schema publishes its version and settings rules", () => {
    const { schemaText } = require("../../../src/cli/schemas.js");
    const result = JSON.parse(schemaText("result"));
    const [plan, conversion] = result.oneOf;
    assert.equal(plan.properties.schemaVersion.const, 3);
    assert.equal(conversion.properties.schemaVersion.const, 3);
    assert.deepEqual(conversion.anyOf[0].properties.settings.properties.quality, { type: "integer", minimum: 1, maximum: 100 });
});

test("separate transports preserve the observed path and human output escapes controls", async () => {
    const { report } = require("../../../src/cli/transport.js");
    const { runOutcome } = require("../../../src/core/outcomes.js");
    const result = { ...runOutcome([saved]), elapsedMs: 1000 };
    const errors = stream(), output = stream();
    assert.equal(await report({ operation: "convert", machine: false }, result, output, errors), 0);
    assert.ok(output.text.includes("/case/photo\\u{a}\\u{1b}\\u{202e}.pdf"));
    assert.equal(errors.text, "");
    const exact = stream();
    assert.equal(await report({ operation: "convert", machine: true }, result, exact, errors), 0);
    assert.equal(JSON.parse(exact.text).documents[0].output, original);
    assert.equal(exact.text.split("\n").length, 2);
});

test("diagnostics omit structured stacks without changing the current outcome", async () => {
    const { report } = require("../../../src/cli/transport.js");
    const { runOutcome } = require("../../../src/core/outcomes.js");
    const diagnostic = { stack: "internal", message: "Corrupt", nested: { stack: "inner", message: "condition" } };
    const result = runOutcome([saved], [], [{ code: "cleanup", stage: "cleanup", message: "Trouble\rhere", params: {}, diagnostic }]);
    const errors = stream(), output = stream();
    assert.equal(await report({ operation: "convert", machine: true }, result, output, errors), 1);
    assert.equal(errors.text, "");
    assert.equal(JSON.parse(output.text).issues[0].diagnostic.nested.stack, undefined);
    assert.equal(diagnostic.nested.stack, "inner");
    const human = stream();
    await report({ operation: "convert", machine: false }, result, stream(), human);
    assert.match(human.text, /Trouble\\u\{d\}here/u);
});

test("a failed machine write attempts one plain diagnostic and leaves the saved outcome intact", async () => {
    const { report } = require("../../../src/cli/transport.js");
    const { runOutcome } = require("../../../src/core/outcomes.js");
    const result = runOutcome([saved]);
    const errors = stream();
    assert.equal(await report({ operation: "convert", machine: true }, result, stream({ fail: true }), errors), 1);
    assert.equal(errors.text, "Standard output could not be completed.\n");
    assert.equal(result.documents[0].output, original);
});
