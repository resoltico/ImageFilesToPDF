"use strict";

/*
 * Loaded into an engine or CLI child with --require, this injects the one
 * fault named by IFTP_TEST_FAULT: a race or an operating-system failure that a
 * real run cannot be made to produce on cue. Everything else stays real.
 */

const fs = require("node:fs");
const { setImmediate } = require("node:timers");

const FAULTS = {
    "executable-stat-fails"() {
        const { statSync } = fs;
        fs.statSync = (file, ...args) => {
            if (file === process.env.IMAGE_FILES_TO_PDF_VIPSHEADER) {
                throw new TypeError("Injected: executable observation failed.");
            }
            return statSync(file, ...args);
        };
    },
    // A process that cannot install its signal handlers.
    "signal-handlers"() {
        const listen = process.on;
        process.on = function on(event, listener) {
            if (String(event).startsWith("SIG")) { throw new Error("Injected: signal handlers are unavailable."); }
            return listen.call(this, event, listener);
        };
    },
    // Standard input that cannot be read from at all.
    "stdin-unreadable"() {
        process.stdin.pipe = () => { throw new Error("Injected: standard input is unavailable."); };
    },
    "stdin-read-error"() {
        const { pipe: nativePipe } = process.stdin;
        process.stdin.pipe = function pipe(target, options) {
            const result = nativePipe.call(this, target, options);
            setImmediate(() => this.destroy(new Error("Injected: standard input read failed.")));
            return result;
        };
    },
    "receipt-serialization-fails"() {
        const { stringify } = JSON;
        let first = true;
        JSON.stringify = (value, ...args) => {
            if (first && value?.operation === "plan" && Object.hasOwn(value, "schemaVersion")) {
                first = process.env.IFTP_TEST_PERSIST_FAILURE === "1";
                throw new Error("Injected: receipt serialization failed");
            }
            return stringify(value, ...args);
        };
    },
    "command-close-fails"() {
        const { off: nativeOff } = process;
        process.off = function off(event, listener) {
            if (event === "SIGINT") { throw new Error("Injected: command teardown failed"); }
            return nativeOff.call(this, event, listener);
        };
    },
    "stdout-write-throws"() {
        process.stdout.write = () => { throw new Error("Injected: standard output write threw."); };
    },
    "settings-question-write-fails"() {
        const { write: nativeWrite } = process.stdout;
        process.stdout.write = function write(line, encoding, done) {
            if (JSON.parse(line).type === "settings-needed") {
                process.stderr.write("Injected: the settings question could not be written.\n");
                process.nextTick(() => done(new Error("Injected: settings question write failed.")));
                return false;
            }
            return nativeWrite.call(this, line, encoding, done);
        };
    },
    // The request file is replaced by something else between its stat and its open.
    "request-replaced"() {
        const { open } = fs.promises;
        fs.promises.open = async (...args) => {
            const handle = await open(...args);
            handle.stat = () => Promise.resolve({ isFile: () => false });
            return handle;
        };
    }
};

const fault = FAULTS[process.env.IFTP_TEST_FAULT];
if (!fault) { throw new Error(`Unknown injected fault: ${process.env.IFTP_TEST_FAULT}`); }
fault();
