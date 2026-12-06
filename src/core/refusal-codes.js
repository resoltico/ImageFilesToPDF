"use strict";

const { SOURCE_REFUSAL_CODES } = require("./source-policy.js");
const { SELECTION_REFUSAL_CODES } = require("./selection-policy.js");

const REFUSAL_CODES = Object.freeze([...new Set([...SOURCE_REFUSAL_CODES, ...SELECTION_REFUSAL_CODES])]);
module.exports = { REFUSAL_CODES };
