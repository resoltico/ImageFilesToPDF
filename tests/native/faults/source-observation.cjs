"use strict";

const fs = require("node:fs");
const path = require("node:path");

const { IFTP_TEST_SOURCE, IFTP_TEST_SOURCE_PHASE, IFTP_TEST_SOURCE_ERRNO, IFTP_TEST_PUBLICATION_DENIED } = process.env;
const message = `Injected ${IFTP_TEST_SOURCE_PHASE} observation failure.`;
const failure = IFTP_TEST_SOURCE_ERRNO
    ? Object.assign(new Error(message), { code: IFTP_TEST_SOURCE_ERRNO })
    : new TypeError(message);
const target = (file) => typeof file === "string" && path.normalize(file) === IFTP_TEST_SOURCE;

function injectStat() {
    // Named call sites identify the source phase in both source and bundle.
    const caller = IFTP_TEST_SOURCE_PHASE === "admission" ? "at Object.fileFacts" : "at Object.capture";
    const { lstatSync } = fs;
    fs.lstatSync = (file, ...args) => {
        if (target(file) && new Error().stack.includes(caller)) { throw failure; }
        return lstatSync(file, ...args);
    };
}

if (IFTP_TEST_SOURCE_PHASE === "access") {
    const { accessSync } = fs;
    fs.accessSync = (file, ...args) => {
        if (target(file)) { throw failure; }
        return accessSync(file, ...args);
    };
} else if (["inspection", "capture-open"].includes(IFTP_TEST_SOURCE_PHASE)) {
    const { open } = fs.promises;
    fs.promises.open = (file, ...args) => {
        if (target(file) && (IFTP_TEST_SOURCE_PHASE === "inspection" || new Error().stack.includes("Object.capture"))) { throw failure; }
        return open(file, ...args);
    };
} else if (IFTP_TEST_SOURCE_PHASE) {
    injectStat();
}

const { IFTP_TEST_HANDLE, IFTP_TEST_HANDLE_PRIMARY, IFTP_TEST_HANDLE_CLOSE_FAILS, IFTP_TEST_PUBLICATION_CROSS_DEVICE } = process.env;

function injectHandleFailure(handle, kind) {
    if (IFTP_TEST_HANDLE_CLOSE_FAILS) {
        const { close } = handle;
        handle.close = async () => {
            await close.call(handle);
            throw Object.assign(new Error(`Injected ${kind} close failure.`), { code: "EIO" });
        };
    }
    const writes = kind === "output" || kind === "staging";
    if (IFTP_TEST_HANDLE_PRIMARY === "stop") {
        const method = writes ? "write" : "read";
        const operation = handle[method];
        handle[method] = (...args) => {
            process.emit("SIGINT");
            return operation.call(handle, ...args);
        };
    } else if (IFTP_TEST_HANDLE_PRIMARY) {
        const error = IFTP_TEST_HANDLE_PRIMARY === "ordinary"
            ? Object.assign(new Error(`Injected ${kind} I/O failure.`), { code: "EIO" })
            : new TypeError(`Injected ${kind} work fault.`);
        handle[writes ? "write" : "stat"] = () => Promise.reject(error);
    }
}

if (IFTP_TEST_HANDLE) {
    const { open } = fs.promises;
    let captureOpen = false;
    fs.promises.open = async (file, flags, ...args) => {
        const capture = target(file) && new Error().stack.includes("Object.capture");
        const handle = await open(file, flags, ...args);
        if (target(file)) {
            captureOpen = capture;
            if (!captureOpen && IFTP_TEST_HANDLE === "inspect") { injectHandleFailure(handle, "inspect"); }
            if (captureOpen && IFTP_TEST_HANDLE === "input") { injectHandleFailure(handle, "input"); }
        }
        if (flags === "wx" && captureOpen && IFTP_TEST_HANDLE === "output" && path.basename(file) === "input-0") {
            captureOpen = false;
            injectHandleFailure(handle, "output");
        }
        if (flags === "wx" && IFTP_TEST_HANDLE === "staging" && path.basename(file) === "ready.pdf") {
            injectHandleFailure(handle, "staging");
        }
        return handle;
    };
}

if (IFTP_TEST_PUBLICATION_DENIED || IFTP_TEST_PUBLICATION_CROSS_DEVICE) {
    const { linkSync } = fs;
    fs.linkSync = (from, to) => {
        const destination = path.resolve(to);
        if (destination === IFTP_TEST_PUBLICATION_DENIED) {
            throw Object.assign(new Error("Injected publication permission failure."), { code: "EACCES" });
        }
        if (destination === IFTP_TEST_PUBLICATION_CROSS_DEVICE) {
            throw Object.assign(new Error("Injected cross-device publication."), { code: "EXDEV" });
        }
        return linkSync(from, to);
    };
}
