"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const loaded = {};
test.before(() => {
    Object.assign(loaded, require("../../../src/cli/exit-code.js"));
});

test("declared machine outcomes retain their shell exit statuses", () => {
    for (const [state, expected] of [["complete", 0], ["incomplete", 1], ["canceled", 1], ["invalid-request", 2], ["setup-failed", 3]]) {
        assert.equal(loaded.exitCode({ state }), expected, state);
    }
});

test("the CLI refuses to attach an exit status to an undeclared outcome", () => {
    assert.throws(() => loaded.exitCode({ state: "future" }), /Unknown run outcome: future/u);
});
