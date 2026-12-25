"use strict";
const { inspectModule } = require("../../../tests/unit/ports/inspect-module.cjs");
const test = require("node:test");
const assert = require("node:assert/strict");
const { runInNewContext } = require("node:vm");
const { RUN_OUTCOME, runOutcome } = require("../../../src/core/outcomes.js");
const { completionMessage } = inspectModule(require.resolve("../../../src/finder/quick-action/completion.js"), ["completionMessage"]);
const { exitCode } = require("../../../src/cli/exit-code.js");
const { assertReceipt } = require("../../../tests/integration/lib/receipt.cjs");
const { setupToolProblem, setupFailure } = require("../../../src/core/setup.js");
const { schemaText } = require("../../../src/cli/schemas.js");
const { resultText, displayPath } = require("../../../src/cli/receipt.js");
const receiptSchema = JSON.parse(schemaText("result"));

test("every declared run outcome has an exchange value, CLI status and Finder headline", () => {
    const expected = {
        complete: [0, "Created 1 PDF."],
        incomplete: [1, "Finished with issues."],
        canceled: [1, "Stopped. No PDF was created."],
        "invalid-request": [2, "The request is invalid."],
        "setup-failed": [3, "Setup failed."]
    };
    const kinds = Object.values(RUN_OUTCOME).sort();
    assert.deepEqual([...receiptSchema.oneOf[0].properties.state.enum].sort(), kinds);
    assert.deepEqual(Object.keys(expected).sort(), kinds);
    const saved = { state: "saved", output: "/image.pdf", sources: ["/image.png"], pages: 1, issues: [] };
    const failure = { state: "failed", sources: ["/image.png"], pages: 0, issues: [] };
    for (const state of kinds) {
        const [status, headline] = expected[state];
        const receipt = { ...runOutcome([state === "complete" ? saved : failure]), state };
        assert.equal(exitCode(receipt), status);
        assert.equal(completionMessage(receipt).split("\n")[0], headline);
    }
    const invalid = { ...runOutcome(), state: "undeclared" };
    assert.throws(() => exitCode(invalid), /Unknown run outcome/u);
    assert.throws(() => completionMessage(invalid), /Unknown run outcome/u);
});

test("the installation hint is a separate setup issue in the exchange and Finder completion", () => {
    const missing = setupToolProblem("tool-missing", "vipsheader", undefined, { cause: "missing" });
    const { issues } = setupFailure([missing], "darwin");
    const receipt = runOutcome([], [], issues);
    assertReceipt(JSON.parse(resultText("convert", receipt, displayPath)));
    assert.equal(exitCode(receipt), 3);
    assert.deepEqual(receipt.issues.map(({ code }) => code), ["tool-missing", "install-hint"]);
    const text = completionMessage(receipt);
    assert.match(text, /^Setup failed\./u);
    assert.match(text, /vipsheader could not be found\./u);
    assert.match(text, /Install libvips\. See the installation guide .*#macos/u);
});

test("the CLI runtime guard includes the platform guide and preserves data-only receipt parameters", async () => {
    const { guardedBundle } = await import("../../node-boot.mjs");
    const candidate = guardedBundle("throw new Error('The unsupported runtime reached the bundle.');", "26.13.1");
    for (const [platform, section] of [["darwin", "macos"], ["linux", "linux"], ["win32", "windows"]]) {
        const output = {};
        const process = { argv: ["node", "program", "machine", "convert"], platform, versions: { node: "25.9.0" } };
        const requireStub = (moduleName) => {
            assert.equal(moduleName, "node:fs");
            return { writeSync(stream, record) { output[stream] = record; } };
        };
        runInNewContext(candidate, { process, require: requireStub });
        assert.equal(process.exitCode, 3);
        const receipt = JSON.parse(output[1]);
        assertReceipt(receipt);
        assert.deepEqual(receipt.issues[0].params, { minimum: "26.13.1", found: "25.9.0" });
        const wording = `Node.js 26.13.1 or later is required. Found Node.js 25.9.0. See the installation guide (https://github.com/resoltico/ImageFilesToPDF#${section}).`;
        assert.equal(receipt.issues[0].message, wording);
        assert.equal(output[2], undefined);
    }
});

test("doctor reports an unsupported Node version without evaluating the CLI bundle", async () => {
    const { guardedBundle } = await import("../../node-boot.mjs");
    const candidate = guardedBundle("throw new Error('The unsupported runtime reached the bundle.');", "26.15.1");
    for (const [flags, scope] of [[["--json", "--plan"], "inspection"], [["--json"], "conversion"], [[], null]]) {
        const output = {};
        const process = { argv: ["node", "program", "doctor", ...flags], platform: "linux", versions: { node: "26.15.0" } };
        runInNewContext(candidate, { process, require(name) {
            assert.equal(name, "node:fs");
            return { writeSync(stream, record) { output[stream] = record; } };
        } });
        assert.equal(process.exitCode, 1);
        if (scope === null) {
            assert.equal(output[1], undefined);
            assert.match(output[2], /Found Node\.js 26\.15\.0/u);
        } else {
            assert.equal(output[2], undefined);
            const { healthy, scope: observed, checks } = JSON.parse(output[1]);
            assert.deepEqual([healthy, observed, checks[0].id, checks[0].status, checks[0].version],
                [false, scope, "node", "failed", "26.15.0"]);
        }
    }
});
