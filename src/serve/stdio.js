"use strict";

const { Transform } = require("node:stream");
const { TextDecoder } = require("node:util");
const { message } = require("../core/messages.js");
const { encodeMessage } = require("../core/protocol.js");

function lineWriter(output) {
    output.on("error", () => undefined);
    let tail = Promise.resolve(true);
    return (event) => {
        const line = encodeMessage("engine", event);
        tail = tail.then((success) => success && new Promise((resolve) => {
            output.write(line, "utf8", (error) => resolve(!error));
        }));
        return tail;
    };
}

function utf8Lines(input) {
    const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
    let buffered = "";
    function lines(chunk, stream) {
        buffered += chunk;
        let newline = buffered.indexOf("\n");
        while (newline !== -1) {
            stream.push(buffered.slice(0, newline));
            buffered = buffered.slice(newline + 1);
            newline = buffered.indexOf("\n");
        }
    }
    const decoded = new Transform({
        readableObjectMode: true,
        transform(chunk, encoding, next) {
            try { lines(decoder.decode(chunk, { stream: true }), this); next(); }
            catch { next(new Error(message("engineInvalidUtf8"))); }
        },
        flush(next) {
            try { lines(decoder.decode(), this); }
            catch { next(new Error(message("engineInvalidUtf8"))); return; }
            next(buffered ? new Error(message("engineMessageIncomplete")) : undefined);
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
