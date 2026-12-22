"use strict";
const { message } = require("../../core/messages.js");

const RADIX = 16;
const ESCAPE_DIGITS = 4;

const NATIVE_FRAME_BYTES = 8388608;
const WINDOWS_DIRECTORY_LIMIT = "directory-too-large";
const WINDOWS_REFUSAL_FIELDS = 2;
const WINDOWS_SCRATCH_FAILURE_FIELDS = 4;

function encodeHelperRequest(request, ascii = false) {
    const json = JSON.stringify(request);
    return ascii ? json.replace(/[^\p{ASCII}]/gu, (point) => point.split("").map((unit) =>
        `\\u${unit.charCodeAt(0).toString(RADIX).padStart(ESCAPE_DIGITS, "0")}`).join("")) : json;
}

function readHelperReply(line) {
    try { return JSON.parse(line); }
    catch { throw new Error(message("platformHelperReplyNotJson")); }
}

function windowsReply(value, request) {
    // Anything but a plain object with a boolean ok -- null, a scalar, an array -- is refused here.
    if (Array.isArray(value) || typeof value?.ok !== "boolean") { throw new Error(message("windowsHelperInvalidReply")); }
    if (Object.hasOwn(value, "refusal")) {
        if (value.ok || value.refusal !== WINDOWS_DIRECTORY_LIMIT || request?.type !== "entries" ||
            Object.keys(value).length !== WINDOWS_REFUSAL_FIELDS) { throw new Error(message("windowsHelperInvalidReply")); }
        return value;
    }
    if (value.ok ? !Object.hasOwn(value, "value") : !Number.isInteger(value.code) || typeof value.diagnostic !== "string") {
        throw new Error(message("windowsHelperInvalidReply"));
    }
    if (Object.hasOwn(value, "scratchParent") &&
        (value.ok || typeof value.scratchParent !== "string" || !value.scratchParent ||
            Object.keys(value).length !== WINDOWS_SCRATCH_FAILURE_FIELDS)) { throw new Error(message("windowsHelperInvalidReply")); }
    return value;
}

module.exports = { NATIVE_FRAME_BYTES, WINDOWS_DIRECTORY_LIMIT, encodeHelperRequest, readHelperReply, windowsReply };
