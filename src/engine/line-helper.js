"use strict";
const { spawn } = require("node:child_process");
const { Buffer } = require("node:buffer");
const { TextDecoder } = require("node:util");
const { once } = require("node:events");
const process = require("node:process");
const { NATIVE_FRAME_BYTES, encodeHelperRequest, readHelperReply } = require("./platform/helper-codec.js");
const { setTimeout, clearTimeout } = require("node:timers");

const REQUEST_LIMIT_MS = 900000;
const DRAIN_LIMIT_MS = 1000;
const QUEUE_LIMIT = 32;
const LINE_FEED = 10;
const decoder = new TextDecoder("utf-8", { fatal: true });

function helperReplies(child, terminate, validate) {
    let chunks = [], length = 0, pending = null, poison = null;
    let diagnosticBytes = 0, diagnostics = [];
    let drain = null;
    const terminal = Promise.withResolvers();
    function seal(error) {
        clearTimeout(drain);
        poison ??= error;
        terminal.resolve(poison);
        pending?.reject(poison);
        pending = null;
        chunks = [];
    }
    function fail(error) {
        seal(error);
        terminate();
    }
    function ended() {
        const detail = Buffer.concat(diagnostics).toString("utf8").trim();
        seal(new Error(detail || "The platform helper ended before answering."));
    }
    function receive(chunk) {
        if (poison) { return; }
        const newline = chunk.indexOf(LINE_FEED);
        const part = newline < 0 ? chunk : chunk.subarray(0, newline);
        length += part.length;
        if (!pending || (newline >= 0 && newline !== chunk.length - 1)) {
            fail(new Error("The platform helper sent an unsolicited response."));
            return;
        }
        if (length > NATIVE_FRAME_BYTES) {
            fail(new Error("The platform helper response exceeded its byte limit."));
            return;
        }
        chunks.push(part);
        if (newline < 0) { return; }
        try {
            const reply = readHelperReply(decoder.decode(Buffer.concat(chunks, length)));
            pending.resolve(validate(reply, pending.request));
            pending = null;
            chunks = [];
            length = 0;
        } catch (error) { fail(error); }
    }
    function beginDraining() {
        if (!poison) { drain ??= setTimeout(() => { ended(); terminate(); }, DRAIN_LIMIT_MS); }
    }
    function inputFailed(error) {
        // Windows reports EOF and POSIX commonly reports EPIPE for a closed input pipe.
        if (error.code === "EPIPE" || error.code === "EOF") { beginDraining(); }
        else { fail(error); }
    }
    child.stdout.on("data", receive);
    child.stderr.on("data", (chunk) => {
        diagnosticBytes += chunk.length;
        if (diagnosticBytes > NATIVE_FRAME_BYTES) {
            diagnostics = [];
            fail(new Error("The platform helper diagnostics exceeded their byte limit."));
        } else { diagnostics.push(chunk); }
    });
    child.on("error", fail);
    child.on("exit", beginDraining);
    child.on("close", ended);
    child.stdin.on("error", inputFailed);
    return {
        async ask(frame, request, timeoutMs) {
            if (poison) { throw poison; }
            if (drain !== null) { throw await terminal.promise; }
            const result = Promise.withResolvers();
            pending = { ...result, request };
            const deadline = setTimeout(() => fail(new Error("The platform helper did not answer before its deadline.")), timeoutMs);
            try {
                try { child.stdin.write(frame); }
                catch (error) { inputFailed(error); }
                return await result.promise;
            } finally { clearTimeout(deadline); }
        }
    };
}

async function settle(child, closed, terminate, timeoutMs) {
    let timer = null;
    const timeout = new Promise((unused, reject) => {
        timer = setTimeout(() => {
            terminate();
            child.stdout.destroy();
            child.stderr.destroy();
            child.stdin.destroy();
            child.unref();
            reject(new Error("The platform helper did not settle after shutdown."));
        }, timeoutMs);
    });
    try { await Promise.race([closed, timeout]); }
    finally { clearTimeout(timer); }
}

function helperSession(file, args, { detached, ascii = false, validate = (reply) => reply, shutdownTimeoutMs = DRAIN_LIMIT_MS, env }) {
    const child = spawn(file, args, { stdio: ["pipe", "pipe", "pipe"], detached, windowsHide: true, env });
    const closed = once(child, "close");
    const terminate = () => { if (child.exitCode === null && child.signalCode === null) { child.kill("SIGKILL"); } };
    process.once("exit", terminate);
    closed.catch(() => undefined);
    const replies = helperReplies(child, terminate, validate);
    let bytes = 0, closing = false, queued = 0, tail = Promise.resolve();

    return {
        request(request, { timeoutMs = REQUEST_LIMIT_MS } = {}) {
            const line = encodeHelperRequest(request, ascii);
            const size = Buffer.byteLength(line);
            if (size > NATIVE_FRAME_BYTES) { return Promise.reject(new Error("The platform helper request exceeded its byte limit.")); }
            if (closing || queued >= QUEUE_LIMIT || bytes + size > NATIVE_FRAME_BYTES) {
                return Promise.reject(new Error("The platform helper cannot accept another request."));
            }
            queued += 1;
            bytes += size;
            const response = tail.then(async () => {
                try { return await replies.ask(`${line}\n`, request, timeoutMs); }
                finally { queued -= 1; bytes -= size; }
            });
            tail = response.catch(() => undefined);
            return response;
        },
        async close() {
            closing = true;
            try {
                await tail;
                child.stdin.end();
                await settle(child, closed, terminate, shutdownTimeoutMs);
            } finally { process.off("exit", terminate); }
        }
    };
}

module.exports = { helperSession };
