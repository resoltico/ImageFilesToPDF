"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");
const { requireDestination } = require("../../../src/core/conversion-request.js");

test("destination validation identifies the exact field that cannot be accepted", () => {
    const cases = [
        [{ kind: "beside-sources", mode: "separate", timestamp: "20261206_123000" }, "destination-timestamp", "destination.timestamp", /only available for combined PDFs/u],
        [{ kind: "beside-sources" }, "destination-mode", "destination.mode", /combined or separate/u],
        [{ kind: "directory", path: "/out", mode: "separate" }, "destination-mode", "destination.mode", /explicit destination determines the mode/u],
        [{ kind: "file", path: 5 }, "destination-path", "destination.path", /path/u],
        [{ kind: "file", path: "/out.pdf", unexpected: true }, "request-field", "destination.unexpected", /Unknown request field/u]
    ];
    for (const [destination, code, field, wording] of cases) {
        assert.throws(() => requireDestination(destination), (error) => {
            assert.deepEqual(error.issues.map((issue) => [issue.code, issue.field]), [[code, field]]);
            assert.match(error.message, wording);
            return true;
        });
    }
});
