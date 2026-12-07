"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");
const { runOutcome } = require("../../../src/core/outcomes.js");
const { reportText } = require("../../../src/core/run-report.js");

test("a canceled issue does not repeat the Stopped headline", () => {
    const document = { state: "canceled", sources: ["/image.jpg"], pages: 1,
        issues: [{ code: "canceled", stage: "publication", params: {}, message: "Stopped." }] };
    const report = reportText(runOutcome([document]));
    assert.equal(report.match(/Stopped\./gu)?.length, 1);
    assert.doesNotMatch(report, /Other issues:/u);
});
