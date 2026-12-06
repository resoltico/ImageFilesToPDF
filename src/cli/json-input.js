"use strict";

const fs = require("node:fs");
const { Buffer } = require("node:buffer");
const { TextDecoder } = require("node:util");
const { stdin } = require("node:process");
const { UserCanceled, OperationError } = require("../core/errors.js");
const { message } = require("../core/messages.js");

const MAX_REQUEST_MIB = 1;
const MEBIBYTE = 1048576;
const MAX_REQUEST_BYTES = MAX_REQUEST_MIB * MEBIBYTE;
const DECODER = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

function inputError({ stage, field }, code, text, params = {}) {
    const issue = { stage, field, code, message: text, params };
    return new OperationError(issue.message, { issues: [issue] });
}

function oversized(field) {
    return inputError({ stage: "request", field }, "request-too-large", message("jsonTooLarge", { maximum: String(MAX_REQUEST_MIB) }));
}

async function readFileBytes(path, field, signal) {
    let file = null;
    const notRegular = () => inputError({ stage: "request", field }, "request-not-regular",
        message("jsonNotRegular", { path }), { path });
    try {
        if (!(await fs.promises.stat(path)).isFile()) {
            throw notRegular();
        }
        // eslint-disable-next-line no-bitwise -- A FIFO substituted before open must not block before fstat.
        file = await fs.promises.open(path, fs.constants.O_RDONLY | (fs.constants.O_NONBLOCK ?? 0));
        if (!(await file.stat()).isFile()) {
            throw notRegular();
        }
        const buffer = Buffer.alloc(MAX_REQUEST_BYTES + 1);
        let offset = 0;
        while (offset < buffer.length) {
            if (signal.aborted) { throw new UserCanceled(); }
            const { bytesRead } = await file.read(buffer, offset, buffer.length - offset);
            if (bytesRead === 0) { return buffer.subarray(0, offset); }
            offset += bytesRead;
        }
        throw oversized(field);
    } finally { await file?.close(); }
}

async function fileBytes(path, field, signal) {
    try { return await readFileBytes(path, field, signal); }
    catch (error) {
        if (error instanceof UserCanceled || error.issues) { throw error; }
        if (signal.aborted) { throw new UserCanceled(); }
        if (typeof error.code !== "string") { throw error; }
        const id = error.code === "ENOENT" ? "jsonFileMissing" : "jsonFileUnreadable";
        throw inputError({ stage: "request", field }, "request-unreadable", message(id, { path }), { path });
    }
}

function stdinBytes(field, signal) {
    if (signal.aborted) { return Promise.reject(new UserCanceled()); }
    if (stdin.isTTY) {
        return Promise.reject(inputError({ stage: "request", field }, "request-terminal", message("jsonTerminal")));
    }
    return new Promise((resolve, reject) => {
        const chunks = [];
        let size = 0;
        const handlers = {
            data(chunk) {
                size += chunk.length;
                if (size > MAX_REQUEST_BYTES) { handlers.finish(oversized(field)); }
                else { chunks.push(chunk); }
            },
            end: () => handlers.finish(),
            failure: () => handlers.finish(inputError({ stage: "request", field }, "request-unreadable", message("jsonStdinUnreadable"))),
            stop: () => handlers.finish(new UserCanceled()),
            finish(error) {
                stdin.destroy();
                stdin.off("data", handlers.data);
                stdin.off("end", handlers.end);
                stdin.off("error", handlers.failure);
                signal.removeEventListener("abort", handlers.stop);
                if (error) { reject(error); }
                else { resolve(Buffer.concat(chunks, size)); }
            }
        };
        signal.addEventListener("abort", handlers.stop, { once: true });
        stdin.on("data", handlers.data);
        stdin.once("end", handlers.end);
        stdin.once("error", handlers.failure);
    });
}

/** JSON.parse validates syntax. On valid JSON, these tokens locate decoded object keys. */
function checkDuplicateKeys(text, field) {
    const stack = [];
    const tokens = /[{}[\]]|"(?:[^"\\]|\\.)*"\s*:?/gu;
    for (const [token] of text.matchAll(tokens)) {
        if (token === "{") { stack.push(new Set()); }
        else if (token === "[") { stack.push(null); }
        else if (token === "}" || token === "]") { stack.pop(); }
        else if (token.endsWith(":")) {
            const keys = stack.at(-1);
            const key = JSON.parse(token.slice(0, -1));
            if (keys.has(key)) { throw inputError({ stage: "request", field }, "duplicate-key", message("jsonDuplicateKey", { key: JSON.stringify(key) })); }
            keys.add(key);
        }
    }
}

function decode(data, field) {
    try { return DECODER.decode(data); }
    catch { throw inputError({ stage: "request", field }, "request-encoding", message("jsonUtf8")); }
}

function parse(text, field) {
    if (text.startsWith("\uFEFF")) { throw inputError({ stage: "request", field }, "request-encoding", message("jsonBom")); }
    try { return JSON.parse(text); }
    catch { throw inputError({ stage: "request", field }, "request-json", message("jsonMalformed")); }
}

async function readJson(input, field, signal) {
    const data = input === null ? await stdinBytes(field, signal) : await fileBytes(input, field, signal);
    if (signal.aborted) { throw new UserCanceled(); }
    const text = decode(data, field);
    const value = parse(text, field);
    checkDuplicateKeys(text, field);
    if (!value || typeof value !== "object" || Array.isArray(value)) {
        throw inputError({ stage: "request", field }, "request-object", message("jsonObject"));
    }
    return value;
}

module.exports = { readJson };
