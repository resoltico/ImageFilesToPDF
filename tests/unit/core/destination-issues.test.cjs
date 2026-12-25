"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");

test("destination validation identifies the exact field that cannot be accepted", () => {
    const { requireDestination } = require("../../../src/core/conversion-request.js");
    const cases = [
        [null, "request-destination", "destination", /Choose an exact PDF/u],
        [{ kind: "beside-sources", mode: "combined", timestamp: null }, "timestamp", "destination.timestamp", /YYYYMMDD_HHMMSS/u],
        [{ kind: "beside-sources", mode: "separate", timestamp: "20261206_123000" }, "destination-timestamp", "destination.timestamp", /only available for combined PDFs/u],
        [{ kind: "beside-sources" }, "destination-mode", "destination.mode", /combined or separate/u],
        [{ kind: "directory", path: "/out", mode: "separate" }, "destination-mode", "destination.mode", /explicit destination determines the mode/u],
        [{ kind: "file", path: 5 }, "destination-path", "destination.path", /path/u],
        [{ kind: "file", path: "/out.pdf", unexpected: true }, "request-field", "destination.unexpected", /Unknown request field "destination\.unexpected"\./u]
    ];
    for (const [destination, code, field, wording] of cases) {
        assert.throws(() => requireDestination(destination), (error) => {
            assert.deepEqual(error.issues.map((issue) => [issue.code, issue.field]), [[code, field]]);
            assert.match(error.message, wording);
            return true;
        });
    }
});

test("a missing or non-text timestamp cannot enter the Finder destination draft", () => {
    const { validDestination } = require("../../../src/core/conversion-request.js");
    const destination = { kind: "beside-sources", mode: "combined" };
    assert.equal(validDestination(destination, true), true);
    for (const timestamp of [null, 41, ""]) {
        assert.equal(validDestination({ ...destination, timestamp }, true), false);
    }
});

test("a qualified file URL has its own destination path diagnosis", async () => {
    const { PathRefusal } = require("../../../src/core/path-refusal.js");
    const { resolvedDestination } = require("../../../src/core/conversion-request.js");
    const refusal = new PathRefusal("file-url-qualifier");
    const path = "file:///local/annex.pdf?download";
    await assert.rejects(() => resolvedDestination({ kind: "file", path }, () => { throw refusal; }), ({ issues: [issue] }) => {
        assert.deepEqual([issue.code, issue.stage, issue.field, issue.message], [
            "destination-path", "request", "destination.path", "A file URL cannot include a query or a fragment."
        ]);
        return true;
    });
});

test("PDF filenames report the right field and accept the exact directory-entry limit", async () => {
    const { destinationIssues, resolvedDestination } = require("../../../src/core/conversion-request.js");
    const [extension] = destinationIssues({ kind: "file", path: "/out/report.txt" });
    assert.deepEqual([extension.code, extension.field], ["destination-filename", "destination.path"]);
    const limit = `${"x".repeat(251)}.pdf`;
    const draft = { kind: "file", folder: "/out", filename: limit };
    assert.deepEqual(await resolvedDestination(draft, (path) => path, true), { kind: "file", path: `/out/${limit}` });
    const tooLong = `y${limit}`;
    await assert.rejects(() => resolvedDestination({ ...draft, filename: tooLong }, () => assert.fail("Destination must not be resolved."), true),
        ({ issues: [issue] }) => {
            assert.deepEqual([issue.code, issue.field, issue.params], ["name-too-long", "filename", { path: tooLong }]);
            return true;
        });
});
