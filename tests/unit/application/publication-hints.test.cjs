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
    const [{ text }] = reportSections(plan, { operation: "plan" });
    assert.match(text, /On \/output\/, the PDF can be seen while it is being written\./u);
    assert.equal(text.match(/If saving fails/gu)?.length, 1);
    hint = "unknown";
    const [{ text: unknown }] = reportSections(await invoke(), { operation: "plan" });
    assert.doesNotMatch(unknown, /claim strategy|while it is being written/iu);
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
