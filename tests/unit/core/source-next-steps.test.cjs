"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");
const { SOURCE_REFUSAL_CODES, sourceIssue } = require("../../../src/core/source-policy.js");

test("every source refusal gives the reader a next step", () => {
    for (const code of SOURCE_REFUSAL_CODES) {
        const issue = sourceIssue(code, { pages: 2 });
        assert.match(issue.message, /\.\s+[A-Z]/u, `${code} needs a next-step sentence`);
    }
    assert.match(sourceIssue("multiple-images").message, /Export a single frame/iu);
    assert.match(sourceIssue("unreadable", { unavailable: true }).message, /try again/iu);
});
