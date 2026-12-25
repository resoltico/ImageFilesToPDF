"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { versionProblem } = require("../../../src/backend/preflight.js");
const { failedRun, issuesOf } = require("../../../src/core/outcomes.js");

test("libvips versions compare by component", () => {
    for (const version of ["10.0.0", "8.19.20", "8.20.0"]) {
        assert.equal(versionProblem(`vips-${version}`), null);
    }
    for (const version of ["7.99.99", "8.9.99", "8.18.99"]) {
        assert.deepEqual(versionProblem(`vips-${version}`), { cause: "too-old", found: version, minimum: "8.19.0" });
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
