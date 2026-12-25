"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");
const { PATH_PROBLEM, PathRefusal } = require("../../../src/core/path-refusal.js");

test("path refusal kinds remain stable across interfaces", () => {
    assert.deepEqual(PATH_PROBLEM, {
        syntax: "syntax", missing: "missing", unreadable: "unreadable", inUse: "in-use",
        link: "link", unexaminable: "unexaminable", notDirectory: "not-a-folder",
        fileUrlQualifier: "file-url-qualifier", invalidCharacters: "invalid-path-characters",
        notWritable: "not-writable", readOnly: "read-only", nameTooLong: "name-too-long", ambiguousColon: "ambiguous-colon-path"
    });
    const cause = new Error("Synthetic I/O failure.");
    const refusal = new PathRefusal(PATH_PROBLEM.readOnly, cause);
    assert.equal(refusal.message, "read-only");
    assert.equal(refusal.problem, "read-only");
    assert.equal(refusal.cause, cause);
    assert.equal(Object.hasOwn(refusal, "component"), false);
    const missing = new PathRefusal(PATH_PROBLEM.missing, cause, "/outer/missing");
    assert.equal(missing.component, "/outer/missing");
});
