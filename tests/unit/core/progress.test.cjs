"use strict";
const assert = require("node:assert/strict");
const test = require("node:test");
const { isPhase } = require("../../../src/core/progress.js");

test("the wire recognizes every declared progress phase and refuses an empty identifier", () => {
    for (const id of ["CheckingTools", "FindingImages", "CheckingAccess", "CheckingImages", "Capturing",
        "Preparing", "Prepared", "CreatingPdf", "AssemblingPdf", "ValidatingPdf", "SavingPdf", "Saved", "Finished"]) {
        assert.equal(isPhase(`progress${id}`), true, id);
    }
    assert.equal(isPhase(""), false);
});
