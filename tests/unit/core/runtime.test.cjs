"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");

test("the runtime floor checks the complete stable release tuple", () => {
    const { supportsNode } = require("../../../src/core/runtime.js");
    for (const version of ["26.15.0", "v26.15.0", "26.15.1", "26.16.0", "27.0.0"]) { assert.equal(supportsNode(version), true); }
    for (const version of ["20.0.0", "25.15.1", "26.0.0", "26.12.999", "26.14.999", "26.0", "26.15.0-pre", "invalid"]) { assert.equal(supportsNode(version), false); }
});

test("runtime discovery presents each examined executable and leaves absent versions absent", () => {
    const { runtimeUnavailableIssue } = require("../../../src/core/runtime.js");
    const found = [{ path: "/one/node", version: "24.21.0" }, { path: "/two/node" }];
    const checked = runtimeUnavailableIssue(found);
    assert.deepEqual(checked.params, { minimum: "26.15.0", found });
    assert.match(checked.message, /Found \/one\/node \(Node\.js 24\.21\.0\) and \/two\/node\. See the installation guide .*#macos/u);
    const missing = runtimeUnavailableIssue([]);
    assert.deepEqual(missing.params, { minimum: "26.15.0", found: [] });
    assert.match(missing.message, /^Node\.js 26\.15\.0 or later is required\. See the installation guide .*#macos/u);
});

test("only a whole version string at or above the floor is supported", () => {
    const { supportsNode } = require("../../../src/core/runtime.js");
    for (const version of ["26.15.0", "v26.15.0", "26.15.10", "26.16.0", "27.0.0"]) { assert.equal(supportsNode(version), true, version); }
    for (const version of ["26.14.999", "26.12.9", "25.99.99", "x26.15.0", "26.15.0x", "26.13", ""]) { assert.equal(supportsNode(version), false, version); }
});

test("the runtime refusal is a setup issue with data params", () => {
    const { runtimeUnavailableIssue } = require("../../../src/core/runtime.js");
    const issue = runtimeUnavailableIssue([]);
    assert.deepEqual([issue.code, issue.stage, issue.params], ["runtime-unavailable", "setup", { minimum: "26.15.0", found: [] }]);
});
