"use strict";

const assert = require("node:assert/strict");
const Ajv = require("ajv/dist/2020");
let validate = null;

function assertReceipt(receipt) {
    // Compile inside the assertion so a malformed schema fails its TAP test.
    const { schemaText } = require("../../../src/cli/schemas.js");
    validate ??= new Ajv({ allErrors: true }).compile(JSON.parse(schemaText("result")));
    assert.equal(validate(receipt), true, JSON.stringify(validate.errors));
}

function parseReceipt(text) {
    const receipt = JSON.parse(text);
    assertReceipt(receipt);
    return receipt;
}

module.exports = { assertReceipt, parseReceipt };
