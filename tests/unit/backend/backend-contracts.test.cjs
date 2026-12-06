"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { versionProblem } = require("../../../src/backend/preflight.js");
const { failedRun, issuesOf } = require("../../../src/core/outcomes.js");

test("supported stable backend versions accept multi-digit components and refuse older releases", () => {
    for (const version of ["10.0.0", "0.16.20", "0.17.0"]) {
        assert.equal(versionProblem("pdfcpu", `version: v${version}`) === null, true);
    }
    for (const text of ["version: v0.15.99", "prefixversion: v1.0.0", "version: v0.16.3"]) {
        assert.equal(versionProblem("pdfcpu", text) === null, false);
    }
});

test("failure reporting preserves prior refusals and diagnostic observations", () => {
    const rejected = [{ path: "/bad.jpg", reason: "unreadable" }];
    const diagnostics = [{ message: "observer unavailable" }];
    const result = failedRun(new Error("report failed"), { documents: [], rejected, issues: [], diagnostics });
    assert.deepEqual(result.rejected, rejected);
    assert.deepEqual(result.diagnostics, diagnostics);
    assert.equal(result.issues[0].stage, "reporting");
    assert.deepEqual(failedRun(new Error("setup failed")).diagnostics, []);
    assert.equal(issuesOf({ issues: [{ code: "operation" }, null] }, "preparation")[0].code, "fault");
});
