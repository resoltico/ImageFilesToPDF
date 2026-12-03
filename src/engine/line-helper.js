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
    function fail(error) {
        poison ??= error;
        pending?.reject(poison);
        pending = null;
        chunks = [];
        terminate();
    }
    function ended() {
        const detail = Buffer.concat(diagnostics).toString("utf8").trim();
        poison ??= new Error(detail || "The platform helper ended before answering.");
        pending?.reject(poison);
        pending = null;
        chunks = [];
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

    child.stdout.on("data", receive);
    child.stderr.on("data", (chunk) => {
        diagnosticBytes += chunk.length;
        if (diagnosticBytes > NATIVE_FRAME_BYTES) {
            diagnostics = [];
            fail(new Error("The platform helper diagnostics exceeded their byte limit."));
        } else { diagnostics.push(chunk); }
    });
    child.on("error", fail);
    child.on("close", ended);
    child.stdin.on("error", (error) => { if (error.code !== "EPIPE") { fail(error); } });

    return {
        async ask(frame, request) {
            if (poison) { throw poison; }
            if (child.exitCode !== null || child.signalCode !== null) { throw new Error("The platform helper ended before answering."); }
            const result = Promise.withResolvers();
            pending = { ...result, request };
            const deadline = setTimeout(() => fail(new Error("The platform helper did not answer before its deadline.")), REQUEST_LIMIT_MS);
            try {
                child.stdin.write(frame);
                return await result.promise;
            } finally { clearTimeout(deadline); }
        }
    };
}

async function settle(child, closed, terminate) {
    let timer = null;
    const timeout = new Promise((unused, reject) => {
        timer = setTimeout(() => {
            terminate();
            child.stdout.destroy();
            child.stderr.destroy();
            child.stdin.destroy();
            child.unref();
            reject(new Error("The platform helper did not settle after shutdown."));
        }, DRAIN_LIMIT_MS);
    });
    try { await Promise.race([closed, timeout]); }
    finally { clearTimeout(timer); }
}

function helperSession(file, args, { detached, ascii = false, validate = (reply) => reply }) {
    const child = spawn(file, args, { stdio: ["pipe", "pipe", "pipe"], detached, windowsHide: true });
    const closed = once(child, "close");
    const terminate = () => { if (child.exitCode === null && child.signalCode === null) { child.kill("SIGKILL"); } };
    process.once("exit", terminate);
    closed.catch(() => undefined);
    const replies = helperReplies(child, terminate, validate);
    let bytes = 0, closing = false, queued = 0, tail = Promise.resolve();

    return {
        request(request) {
            const line = encodeHelperRequest(request, ascii);
            const size = Buffer.byteLength(line);
            if (size > NATIVE_FRAME_BYTES) { return Promise.reject(new Error("The platform helper request exceeded its byte limit.")); }
            if (closing || queued >= QUEUE_LIMIT || bytes + size > NATIVE_FRAME_BYTES) {
                return Promise.reject(new Error("The platform helper cannot accept another request."));
            }
            queued += 1;
            bytes += size;
            const response = tail.then(async () => {
                try { return await replies.ask(`${line}\n`, request); }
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
                await settle(child, closed, terminate);
            } finally { process.off("exit", terminate); }
        }
    };
}

module.exports = { helperSession };
