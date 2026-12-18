"use strict";

const { message } = require("../core/messages.js");
const { OperationError, errorMessage } = require("../core/errors.js");
const { MAC_OSASCRIPT } = require("../core/system-executables.js");
const { fitsFrame } = require("../finder-wire/frame-size.js");
const { snapshotSelection } = require("./input.js");
const { openFinderScript } = require("./private-file.js");
const { awaitStartup } = require("./ui-startup.js");

function closeFile(handle) {
    // eslint-disable-next-line no-unused-expressions -- Native zero-argument selector.
    handle.closeFile;
}

function finishStartup(release, failure) {
    const cleanup = [];
    for (const close of release.reverse()) {
        try { close(); }
        catch (error) { cleanup.push(errorMessage(error)); }
    }
    if (cleanup.length > 0) {
        throw new OperationError(message(failure ? "finderStartupCleanupFailed" : "finderStartedCleanupFailed",
            { problem: errorMessage(failure) }), { cause: failure, diagnostic: { cleanup } });
    }
    if (failure) { throw failure; }
}

function terminate(task) {
    // eslint-disable-next-line no-unused-expressions -- Native zero-argument selector.
    if (task.running) { task.terminate; }
}

function startInterface(ns, source) {
    const input = openFinderScript(source);
    const release = [() => closeFile(input)];
    let failure = null;
    try {
        const task = ns.NSTask.alloc.init;
        const ready = ns.NSPipe.pipe;
        const output = ready.fileHandleForReading;
        release.push(() => closeFile(output));
        task.executableURL = ns.NSURL.fileURLWithPath(MAC_OSASCRIPT);
        task.arguments = ns(["-l", "JavaScript", "-"]);
        task.standardInput = input;
        task.standardOutput = ready;
        task.standardError = ns.NSFileHandle.fileHandleWithNullDevice;
        try {
            if (!task.launchAndReturnError(ns())) { throw new OperationError(message("finderScriptLaunchFailed")); }
            awaitStartup(ns, output);
        } catch (error) {
            release.push(() => terminate(task));
            throw error;
        }
    } catch (error) { failure = error; }
    finishStartup(release, failure);
}

function launchFinder(input, uiSource = globalThis.iftpEmbeddedFinderUI.finderUI) {
    const selection = JSON.stringify(snapshotSelection(input));
    if (!fitsFrame(selection)) { throw new OperationError(message("finderSelectionTooLarge")); }
    // The selection is a JSON literal in the stdin script. Nothing from Finder
    // is passed through a shell, inherited as an environment value, or put in argv.
    const source = `${uiSource}\nglobalThis.iftpFinderInputs = ${selection};\n`;
    ObjC.import("Foundation");
    startInterface($, source);
}

module.exports = { launchFinder };
