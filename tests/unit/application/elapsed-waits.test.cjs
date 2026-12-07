"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");
const { execute } = require("../../../src/application/workflow.js");
const { exactFixture, settings, workflowOptions } = require("../ports/fake-workflow.cjs");

test("elapsed work excludes review, settings and preview waits", async () => {
    const { app, caps, operations } = exactFixture();
    let elapsed = 100;
    const interaction = {
        kind: "interactive",
        review() { elapsed += 3000; return true; },
        settings() { elapsed += 5000; return { values: settings, destination: { kind: "file", path: "/out/result.pdf" } }; },
        preview() { elapsed += 4000; return true; },
        acceptSettings() { elapsed += 1500; }
    };
    const options = workflowOptions(app, { interaction, capabilities: caps, operations, duration: () => elapsed });
    const result = await execute({ inputItems: ["/page2.png", "/missing.png"] }, options);
    assert.equal(result.documents[0].state, "saved");
    assert.equal(result.elapsedMs, 1500);
});

test("an interactive conversion without a monotonic clock omits elapsed time", async () => {
    const { app, caps, operations } = exactFixture();
    const interaction = {
        kind: "interactive",
        settings: () => ({ values: settings, destination: { kind: "file", path: "/out/result.pdf" } }),
        preview: () => true
    };
    const options = workflowOptions(app, { interaction, capabilities: caps, operations, duration: undefined });
    const result = await execute({ inputItems: ["/page2.png"] }, options);
    assert.equal(result.documents[0].state, "saved");
    assert.equal(Object.hasOwn(result, "elapsedMs"), false);
});
