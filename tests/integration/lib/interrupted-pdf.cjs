"use strict";
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

function interruptBeforePublication(run, source, destination, environment) {
    const witness = `${destination}.witness`;
    const preload = path.resolve(__dirname, "../../native/faults/preload.cjs");
    const options = [environment.NODE_OPTIONS, `--require=${JSON.stringify(preload)}`].filter(Boolean).join(" ");
    const result = run(["convert", "--output", destination, source], {
        env: { ...environment, NODE_OPTIONS: options, IFTP_TEST_FAULT: "crash-before-staged-link",
            IFTP_TEST_FINAL: destination, IFTP_TEST_WITNESS: witness }
    });
    assert.equal(result.signal, "SIGKILL", result.stderr || result.error?.message);
    const staged = fs.readFileSync(witness, "utf8");
    assert.ok(fs.statSync(staged).size > 0);
    assert.equal(fs.existsSync(destination), false);
    return staged;
}

module.exports = { interruptBeforePublication };
