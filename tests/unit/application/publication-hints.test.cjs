"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");
const { execute } = require("../../../src/application/workflow.js");
const { reportSections } = require("../../../src/core/run-report.js");
const { settings, exactFixture, workflowOptions } = require("../ports/fake-workflow.cjs");

const run = (app, invocation, options) => execute(invocation, workflowOptions(app, options));

test("a read-only plan queries a publication hint once per target folder", async () => {
    const { app, caps, operations } = exactFixture();
    const inspected = [];
    let hint = "exclusive-create-expected";
    caps.destinationNames.claimHint = (directory) => {
        inspected.push(directory);
        return Promise.resolve(hint);
    };
    const invoke = () => run(app, {
        operation: "plan", settings: { ...settings, mode: "separate" }, inputItems: ["/page10.png", "/page2.png"],
        destination: { kind: "directory", path: "/output/" }
    }, { capabilities: caps, operations, interaction: { kind: "unattended" } });
    const plan = await invoke();
    assert.equal(plan.state, "complete");
    assert.deepEqual(inspected, ["/output/"]);
    assert.deepEqual(plan.plan.documents.map(({ target }) => target.claimHint), ["exclusive-create-expected", "exclusive-create-expected"]);
    assert.match(reportSections(plan, { operation: "plan" })[0].text, /An exclusive-create save is expected on this volume/u);
    hint = "unknown";
    assert.match(reportSections(await invoke(), { operation: "plan" })[0].text, /The available claim strategy will be checked/u);
    assert.ok(!app.events.some(([event]) => event === "createWorkspace"));
});

test("conversion leaves publication strategy selection to the actual save", async () => {
    const { app, caps, operations } = exactFixture();
    caps.destinationNames.claimHint = () => assert.fail("Conversion must choose the strategy at the actual claim.");
    const result = await run(app, {
        operation: "convert", settings, inputItems: ["/page2.png"],
        destination: { kind: "file", path: "/output/exact.pdf" }
    }, { capabilities: caps, operations, interaction: { kind: "unattended" } });
    assert.equal(result.state, "complete");
    assert.equal(result.documents[0].output, "/output/exact.pdf");
});
