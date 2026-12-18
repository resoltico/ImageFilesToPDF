"use strict";

const { Transform } = require("node:stream");
const { Buffer } = require("node:buffer");
const { TextDecoder } = require("node:util");
const timers = require("node:timers");
const { message } = require("../core/messages.js");
const { encodeMessage } = require("../finder-wire/protocol.js");
const { FRAME_BYTES } = require("../finder-wire/frame-size.js");
const { frameError, engineFrames } = require("../finder-wire/frames.js");
const { outcomePackets } = require("../finder-wire/outcome.js");
const { ClientProtocolError } = require("./dialogue.js");
const { isPhase } = require("../core/progress.js");

const PENDING_CONTROLS = 3;
const LINE_FEED = 10;
const WRITE_LIMIT_MS = 10000;

function writeFrame(output, frame) {
    return new Promise((resolve) => {
        const timer = timers.setTimeout(() => {
            output.destroy();
            resolve(false);
        }, WRITE_LIMIT_MS);
        function written(error) {
            timers.clearTimeout(timer);
            resolve(!error);
        }
        try { output.write(frame, "utf8", written); }
        catch (error) { written(error); }
    });
}

async function writePacket(output, packet) {
    const { first, remaining } = engineFrames(encodeMessage("engine", packet));
    if (!await writeFrame(output, first)) { return false; }
    for (const frame of remaining) {
        if (!await writeFrame(output, frame)) { return false; }
    }
    return true;
}

function lineWriter(output) {
    output.on("error", () => undefined);
    let tail = Promise.resolve(true);
    let controls = 0;
    const pendingPhases = new Set();
    return (event) => {
        // Keep the first pending observation of every phase. Repeated updates
        // can be dropped under backpressure without interrupting controls.
        const phase = event.type === "progress" && isPhase(event.phase) ? event.phase : null;
        if (phase && pendingPhases.has(phase)) { return Promise.resolve(true); }
        if (!phase && controls >= PENDING_CONTROLS) { return Promise.resolve(false); }
        if (phase) { pendingPhases.add(phase); }
        else { controls += 1; }
        tail = tail.then(async (success) => {
            if (!success) { return false; }
            const { first, remaining } = event.type === "outcome" ? outcomePackets(event) : { first: event, remaining: [] };
            if (!await writePacket(output, first)) { return false; }
            for (const packet of remaining) {
                if (!await writePacket(output, packet)) { return false; }
            }
            return true;
        }).catch(() => false).finally(() => {
            if (phase) { pendingPhases.delete(phase); }
            else { controls -= 1; }
        });
        return tail;
    };
}

function utf8Lines(input) {
    const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
    const chunks = [];
    let bytes = 0;
    function collect(chunk) {
        bytes += chunk.length;
        if (bytes > FRAME_BYTES) { throw new ClientProtocolError(frameError()); }
        if (chunk.length > 0) { chunks.push(chunk); }
    }
    function decode() {
        const frame = Buffer.concat(chunks, bytes);
        chunks.length = 0;
        bytes = 0;
        try { return decoder.decode(frame); }
        catch { throw new ClientProtocolError(new Error(message("engineInvalidUtf8"))); }
    }
    function lines(chunk, stream) {
        let start = 0;
        for (let newline = chunk.indexOf(LINE_FEED); newline !== -1; newline = chunk.indexOf(LINE_FEED, start)) {
            collect(chunk.subarray(start, newline));
            stream.push(decode());
            start = newline + 1;
        }
        collect(chunk.subarray(start));
    }
    const decoded = new Transform({
        readableObjectMode: true,
        transform(chunk, encoding, next) {
            try { lines(chunk, this); next(); }
            catch (error) { next(error); }
        },
        flush(next) {
            next(bytes ? new ClientProtocolError(new Error(message("engineMessageIncomplete"))) : undefined);
        }
    });
    const inputError = (error) => decoded.destroy(error);
    input.on("error", inputError);
    input.pipe(decoded);
    let broken = false;
    decoded.on("error", () => { broken = true; });
    return {
        messages: decoded[Symbol.asyncIterator](),
        close() {
            input.unpipe(decoded);
            input.off("error", inputError);
            input.pause();
            decoded.destroy();
            // Input that broke the session is not read again, and is let go so the
            // engine can exit while the client still holds its end open.
            if (broken) { input.destroy(); }
        }
    };
}
module.exports = { lineWriter, utf8Lines };
