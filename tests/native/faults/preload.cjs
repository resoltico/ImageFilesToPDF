"use strict";

/*
 * Loaded into an engine or CLI child with --require, this injects the one
 * fault named by IFTP_TEST_FAULT: a race or an operating-system failure that a
 * real run cannot be made to produce on cue. Everything else stays real.
 */

const fs = require("node:fs");
const { basename, dirname } = require("node:path");
const { setImmediate } = require("node:timers");

const childProcess = require("node:child_process");
const { Buffer } = require("node:buffer");
const { gzipSync, gunzipSync } = require("node:zlib");

function unsupportedLinks() {
    fs.linkSync = () => {
        const code = process.platform === "linux" ? "EPERM" : "ENOTSUP";
        throw Object.assign(new Error("Injected unsupported hard link."), { code });
    };
}

function windowsWithFixtureDownloads(change = (script) => script) {
    const { spawn } = childProcess;
    childProcess.spawn = (executable, args, options) => {
        if (basename(executable).toLowerCase() !== "powershell.exe") { return spawn(executable, args, options); }
        const changes = [...args];
        const index = changes.indexOf("-EncodedCommand") + 1;
        const launch = Buffer.from(changes[index], "base64").toString("utf16le");
        const embedded = /FromBase64String\('(?<script>[\w+/=]+)'\)/u.exec(launch).groups.script;
        const script = gunzipSync(Buffer.from(embedded, "base64")).toString("utf8");
        const lookup = "{ return Read-Downloads }";
        if (!script.includes(lookup)) { throw new Error("Cannot isolate Windows Downloads for this test."); }
        const changed = change(script.replace(lookup, "{ return [IO.Path]::Combine($env:HOME, 'Downloads') }"));
        changes[index] = Buffer.from(launch.replace(embedded, gzipSync(changed).toString("base64")), "utf16le").toString("base64");
        return spawn(executable, changes, { ...options, env: { ...options.env, HOME: process.env.HOME } });
    };
}

function unsupportedRename() {
    unsupportedLinks();
    if (process.platform === "win32") {
        windowsWithFixtureDownloads((script) => script.replace("[ImageFilesToPDFNative]::MoveExclusive($request.from, $request.to); return $true",
            "throw [ComponentModel.Win32Exception]::new(50)"));
    }
    if (process.platform === "darwin") {
        const { spawn } = childProcess;
        childProcess.spawn = (executable, args, options) => {
            const changes = [...args];
            const index = changes.findIndex((value) => value.includes("$.renamex_np(request.from"));
            if (index >= 0) {
                changes[index] = changes[index].replace("Number($.renamex_np(request.from, request.to, 4))", "-1")
                    .replace("Number($.__error()[0])", "45");
            }
            return spawn(executable, changes, options);
        };
    }
}

function stopBeforeWriter() {
    const { openSync, closeSync } = fs;
    let marker = null;
    fs.openSync = (file, ...args) => {
        const fd = openSync(file, ...args);
        if (typeof file === "string" && file.endsWith("/command-in-flight")) { marker = fd; }
        return fd;
    };
    fs.closeSync = (fd) => {
        const result = closeSync(fd);
        if (fd === marker) {
            marker = null;
            fs.writeFileSync(process.env.IFTP_TEST_WITNESS, "Stop before native dispatch.\n");
            process.emit("SIGINT");
        }
        return result;
    };
}

function interruptExclusiveCreate(stop) {
    if (!process.env.IFTP_TEST_CLAIM_VOLUME) { unsupportedRename(); }
    const { open } = fs.promises;
    const limit = Number(process.env.IFTP_TEST_CLAIM_BYTES);
    function interrupt(bytes) {
        fs.writeFileSync(process.env.IFTP_TEST_WITNESS, String(bytes));
        if (stop) { process.emit("SIGINT"); }
        else { process.kill(process.pid, "SIGKILL"); }
    }
    fs.promises.open = async (file, flags, ...options) => {
        const handle = await open(file, flags, ...options);
        if (typeof flags !== "number" || typeof file !== "string" ||
            file.replaceAll("\\", "/") !== process.env.IFTP_TEST_FINAL.replaceAll("\\", "/")) { return handle; }
        if (limit === 0) { interrupt(0); }
        else if (limit > 0) {
            const write = handle.write.bind(handle);
            handle.write = async (buffer, offset, length) => {
                const result = await write(buffer, offset, Math.min(limit, length));
                interrupt(result.bytesWritten);
                return result;
            };
        } else {
            const sync = handle.sync.bind(handle);
            Object.assign(handle, { async sync() {
                await sync();
                interrupt(Number((await handle.stat()).size));
            } });
        }
        return handle;
    };
}

function crashAfterDestinationStaging() {
    const { linkSync } = fs;
    fs.linkSync = (from, to) => {
        if (to === process.env.IFTP_TEST_FINAL) { throw Object.assign(new Error("Forced cross-device link."), { code: "EXDEV" }); }
        return linkSync(from, to);
    };
    const { open } = fs.promises;
    fs.promises.open = async (file, ...args) => {
        const handle = await open(file, ...args);
        if (typeof file === "string" && file.includes("/.ImageFilesToPDF-") && file.endsWith("/ready.pdf")) {
            fs.writeFileSync(process.env.IFTP_TEST_WITNESS, file);
            process.kill(process.pid, "SIGKILL");
        }
        return handle;
    };
}

function crashBeforeStagedLink() {
    const { linkSync } = fs;
    fs.linkSync = (from, to) => {
        if (to !== process.env.IFTP_TEST_FINAL) { return linkSync(from, to); }
        if (!from.includes("/.ImageFilesToPDF-")) { throw Object.assign(new Error("Forced cross-device link."), { code: "EXDEV" }); }
        fs.writeFileSync(process.env.IFTP_TEST_WITNESS, from);
        return process.kill(process.pid, "SIGKILL");
    };
}

function stopAfterMkdir() {
    const { linkSync, mkdirSync } = fs;
    const final = process.env.IFTP_TEST_FINAL;
    fs.linkSync = (from, to) => {
        if (to === final) { throw Object.assign(new Error("Forced cross-device link."), { code: "EXDEV" }); }
        return linkSync(from, to);
    };
    fs.mkdirSync = (directory, ...args) => {
        const created = mkdirSync(directory, ...args);
        if (final && dirname(directory) === dirname(final) && basename(directory).startsWith(".ImageFilesToPDF-")) {
            fs.writeFileSync(process.env.IFTP_TEST_WITNESS, directory);
            process.kill(process.pid, "SIGKILL");
        }
        return created;
    };
}

function denyDestinationStaging() {
    unsupportedRename();
    fs.linkSync = () => { throw Object.assign(new Error("Forced cross-device link."), { code: "EXDEV" }); };
    const { mkdirSync } = fs;
    fs.mkdirSync = (directory, ...args) => {
        if (basename(directory).startsWith(".ImageFilesToPDF-")) {
            fs.writeFileSync(process.env.IFTP_TEST_WITNESS, directory);
            throw Object.assign(new Error("The staging directory was denied."), { code: "EACCES" });
        }
        return mkdirSync(directory, ...args);
    };
}

function denyStagingCopy(write) {
    unsupportedRename();
    fs.linkSync = () => { throw Object.assign(new Error("Forced cross-device link."), { code: "EXDEV" }); };
    const { open } = fs.promises;
    fs.promises.open = async (file, flags, ...options) => {
        if (flags !== "wx" || basename(file) !== "ready.pdf" || !basename(dirname(file)).startsWith(".ImageFilesToPDF-")) {
            return open(file, flags, ...options);
        }
        fs.writeFileSync(process.env.IFTP_TEST_WITNESS, file);
        const failure = Object.assign(new Error("The staging file was denied."), { code: "EACCES" });
        if (!write) { throw failure; }
        const output = await open(file, flags, ...options);
        output.write = () => { throw failure; };
        return output;
    };
}

function refuseOldStageInspection() {
    const { lstatSync } = fs;
    fs.lstatSync = (file, ...args) => {
        if (file === process.env.IFTP_TEST_FINAL) {
            fs.writeFileSync(process.env.IFTP_TEST_WITNESS, file);
            throw Object.assign(new Error("Injected old staging lookup I/O error."), { code: "EIO" });
        }
        return lstatSync(file, ...args);
    };
}

function refusePrivateCandidateLookup(name, witness) {
    const { lstatSync } = fs;
    fs.lstatSync = (file, ...args) => {
        if (typeof file === "string" && basename(file) === name && basename(dirname(file)).startsWith("adopt-")) {
            if (witness) { fs.writeFileSync(witness, file); }
            throw Object.assign(new Error("Injected private candidate lookup I/O error."), { code: "EIO" });
        }
        return lstatSync(file, ...args);
    };
}

function forceCrossDeviceLink(final) {
    const { linkSync } = fs;
    fs.linkSync = (from, to) => {
        if (to === final && !from.includes("/.ImageFilesToPDF-")) {
            throw Object.assign(new Error("Forced cross-device link."), { code: "EXDEV" });
        }
        return linkSync(from, to);
    };
}

function failStagingCleanup() {
    const final = process.env.IFTP_TEST_FINAL;
    forceCrossDeviceLink(final);
    const { rmdirSync } = fs;
    fs.rmdirSync = (directory, ...args) => {
        if (final && dirname(directory) === dirname(final) && basename(directory).startsWith(".ImageFilesToPDF-")) {
            fs.writeFileSync(process.env.IFTP_TEST_WITNESS, directory);
            throw Object.assign(new Error("Forced staging cleanup failure."), { code: "EBUSY" });
        }
        return rmdirSync(directory, ...args);
    };
}

function refuseFirstPrivateRemoval(ownerPrefix = "adopt-") {
    const { rmSync } = fs;
    fs.rmSync = (file, ...args) => {
        if (typeof file === "string" && basename(file) === "staged-0.pdf" && basename(dirname(file)).startsWith(ownerPrefix)) {
            fs.writeFileSync(process.env.IFTP_TEST_WITNESS, file);
            throw Object.assign(new Error("Forced first private PDF cleanup failure."), { code: "EBUSY" });
        }
        return rmSync(file, ...args);
    };
}

function crashAfterPublicationRecord() {
    const { renameSync } = fs;
    fs.renameSync = (from, to) => {
        renameSync(from, to);
        if (typeof to !== "string" || basename(to) !== "retain" || !basename(dirname(to)).startsWith("run-")) { return; }
        const journal = JSON.parse(fs.readFileSync(to, "utf8"));
        if (journal.published && journal.published.path.replaceAll("\\", "/") === process.env.IFTP_TEST_FINAL.replaceAll("\\", "/")) {
            fs.writeFileSync(process.env.IFTP_TEST_WITNESS, to);
            process.kill(process.pid, "SIGKILL");
        }
    };
}

function pauseAdoption() {
    const { renameSync } = fs;
    fs.renameSync = (from, to) => {
        const result = renameSync(from, to);
        if (!to.includes("/adopt-")) { return result; }
        fs.writeFileSync(process.env.IFTP_TEST_WITNESS, "adopted");
        const waiter = new Int32Array(new SharedArrayBuffer(4));
        for (let attempt = 0; attempt < 1200 && !fs.existsSync(process.env.IFTP_TEST_RELEASE); attempt += 1) {
            Atomics.wait(waiter, 0, 0, 25);
        }
        return result;
    };
}

function refuseDestination() {
    const { linkSync } = fs;
    fs.linkSync = (from, to) => {
        if (to.startsWith(process.env.IFTP_TEST_FINAL)) {
            throw Object.assign(new Error("Blocked output folder."), { code: "EACCES" });
        }
        return linkSync(from, to);
    };
}

function refuseAdoptedPdfRead() {
    const { open } = fs.promises;
    fs.promises.open = async (file, flags, ...args) => {
        const handle = await open(file, flags, ...args);
        if (flags === "r" && typeof file === "string" && file.includes("/adopt-") && basename(file) === "staged-0.pdf") {
            handle.read = () => Promise.reject(Object.assign(new Error("Injected PDF read I/O error."), { code: "EIO" }));
        }
        return handle;
    };
}

const FAULTS = {
    "windows-fixture-downloads": windowsWithFixtureDownloads,
    "stop-during-exclusive-create": () => interruptExclusiveCreate(true),
    "crash-during-exclusive-create": () => interruptExclusiveCreate(false),
    "stop-before-writer": stopBeforeWriter,
    "crash-after-destination-staging": crashAfterDestinationStaging,
    "crash-after-stage-mkdir": stopAfterMkdir,
    "crash-before-staged-link": crashBeforeStagedLink,
    "deny-destination-staging": denyDestinationStaging,
    "deny-staging-open": () => denyStagingCopy(false),
    "deny-staging-write": () => denyStagingCopy(true),
    "refuse-old-stage-inspection": refuseOldStageInspection,
    "refuse-private-candidate-lookup": () => refusePrivateCandidateLookup("staged-0.pdf", process.env.IFTP_TEST_WITNESS),
    "refuse-adopted-pdf-read": refuseAdoptedPdfRead,
    "defer-second-candidate": () => refusePrivateCandidateLookup("staged-1.pdf"),
    "refuse-first-private-removal": refuseFirstPrivateRemoval,
    "refuse-live-private-removal": () => refuseFirstPrivateRemoval("run-"),
    "crash-after-publication-record": crashAfterPublicationRecord,
    "force-recovery-copy-and-refuse-private-removal"() {
        forceCrossDeviceLink(process.env.IFTP_TEST_FINAL);
        refuseFirstPrivateRemoval();
    },
    "defer-second-and-fail-downloads-stage"() {
        refusePrivateCandidateLookup("staged-1.pdf");
        failStagingCleanup();
    },
    "defer-second-and-fail-private-removal"() {
        refusePrivateCandidateLookup("staged-1.pdf");
        refuseFirstPrivateRemoval();
    },
    "pause-adoption": pauseAdoption,
    "staging-cleanup-fails": failStagingCleanup,
    "refuse-destination": refuseDestination,
    "link-unsupported": unsupportedLinks,
    "exclusive-rename-unsupported": unsupportedRename,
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
