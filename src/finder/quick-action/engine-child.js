"use strict";
const { OperationError, errorMessage } = require("../../core/errors.js");
const { message } = require("../../core/messages.js");
const { FRAME_BYTES } = require("../../finder-wire/frame-size.js");
const { frameError } = require("../../finder-wire/frames.js");

const POLL_SECONDS = 0.05;
const SHUTDOWN_SECONDS = 10;
const DIAGNOSTIC_UNITS = 16384;
const SIGPIPE = 13;
const SIG_IGN = 1;

class ChildStartError extends OperationError {
    constructor(cause, phase, cleanup) {
        super(message("engineLaunchFailed"), { cause, diagnostic: {
            message: errorMessage(cause), settlement: phase === "launch" ? "unconfirmed" : "not-started", cleanup
        } });
        this.phase = phase;
    }
}

function closeFile(handle) {
    // eslint-disable-next-line no-unused-expressions -- Native zero-argument selector.
    handle.closeFile;
}

function releaseStartup(undo) {
    const cleanup = [];
    for (const release of undo.reverse()) {
        try { release(); }
        catch (error) { cleanup.push(errorMessage(error)); }
    }
    return cleanup;
}

function unreadableBytes(data, ended, diagnosticsOnly) {
    if (!ended && Number(data.length) <= FRAME_BYTES) { return ""; }
    const reason = ended ? "engineInvalidUtf8" : "engineFrameTooLarge";
    if (!diagnosticsOnly) { throw frameError(reason); }
    // Drop the damaged diagnostic bytes and keep draining the pipe to EOF.
    data.setLength(0);
    return `${message(reason)}\n`;
}

function watchPipe(ns, handle, diagnosticsOnly) {
    const { defaultCenter: center } = ns.NSNotificationCenter;
    const { data } = ns.NSMutableData;
    let pending = false;
    let ended = false;
    const lifetime = { callback: ObjC.block(["void", ["id"]], () => { pending = true; }) };
    const token = center.addObserverForNameObjectQueueUsingBlock(ns.NSFileHandleDataAvailableNotification, handle, ns(), lifetime.callback);
    const arm = () => {
        // eslint-disable-next-line no-unused-expressions -- Arm the native one-shot notification.
        handle.waitForDataInBackgroundAndNotify;
    };
    return {
        arm,
        take() {
            if (!pending) { return ""; }
            pending = false;
            const bytes = handle.availableData;
            ended = Number(bytes.length) === 0;
            if (!ended) {
                data.appendData(bytes);
                arm();
            }
            const value = ns.NSString.alloc.initWithDataEncoding(data, ns.NSUTF8StringEncoding);
            if (!value || value.isNil()) { return unreadableBytes(data, ended, diagnosticsOnly); }
            data.setLength(0);
            return String(ObjC.unwrap(value));
        },
        ended: () => ended,
        close() { center.removeObserver(token); lifetime.callback = null; }
    };
}

function taskFor(ns, executable, args) {
    const task = ns.NSTask.alloc.init;
    task.executableURL = ns.NSURL.fileURLWithPath(executable);
    task.arguments = ns(args);
    task.standardInput = ns.NSPipe.pipe;
    task.standardOutput = ns.NSPipe.pipe;
    task.standardError = ns.NSPipe.pipe;
    const environment = ns.NSProcessInfo.processInfo.environment.mutableCopy;
    environment.setObjectForKey(ns("C"), ns("LC_ALL"));
    task.environment = environment;
    return task;
}

function watchOutput(ns, handle, undo, diagnosticsOnly = false) {
    undo.push(() => closeFile(handle));
    const watcher = watchPipe(ns, handle, diagnosticsOnly);
    undo.push(watcher.close);
    watcher.arm();
    return watcher;
}

function childOperations(ns, task, { input, output, errors, previous }) {
    let diagnostic = "";
    let inputClosed = false;
    let broken = false;
    let shutdownAt = null;
    const uptime = () => Number(ns.NSProcessInfo.processInfo.systemUptime);
    const closed = () => output.ended() && errors.ended() && !task.running;
    function finishInput() {
        if (!inputClosed) {
            inputClosed = true;
            shutdownAt = uptime() + SHUTDOWN_SECONDS;
            try {
                closeFile(input);
            } catch { broken = true; }
        }
    }
    function tick() {
        if (shutdownAt !== null && uptime() >= shutdownAt && !closed()) {
            throw new OperationError(message("engineShutdownUnconfirmed"));
        }
        ns.NSRunLoop.currentRunLoop.runUntilDate(ns.NSDate.dateWithTimeIntervalSinceNow(POLL_SECONDS));
        const detail = errors.take();
        diagnostic += detail.slice(0, DIAGNOSTIC_UNITS - diagnostic.length);
        return output.take();
    }
    return {
        send(text) {
            if (inputClosed || broken) { return; }
            try { input.writeData(ns(text).dataUsingEncoding(ns.NSUTF8StringEncoding)); }
            catch { broken = true; }
        },
        inputBroken: () => broken,
        finishInput, tick,
        closed,
        result() {
            if (task.running) { throw new OperationError(message("engineShutdownUnconfirmed")); }
            return { status: Number(task.terminationStatus), diagnostic };
        },
        close() {
            try {
                finishInput();
                while (!closed()) { tick(); }
            } finally {
                try { output.close(); }
                finally {
                    try { errors.close(); }
                    finally { ns.signal(SIGPIPE, previous); }
                }
            }
        }
    };
}

function startChild(executable, args) {
    const undo = [];
    let phase = null;
    try {
        ObjC.import("Foundation");
        const ns = $;
        ObjC.bindFunction("signal", ["long", ["int", "long"]]);
        const task = taskFor(ns, executable, args);
        const input = task.standardInput.fileHandleForWriting;
        undo.push(() => closeFile(input));
        const output = watchOutput(ns, task.standardOutput.fileHandleForReading, undo);
        const errors = watchOutput(ns, task.standardError.fileHandleForReading, undo, true);
        const previous = ns.signal(SIGPIPE, SIG_IGN);
        undo.push(() => ns.signal(SIGPIPE, previous));
        const child = childOperations(ns, task, { input, output, errors, previous });
        const errorSlot = ns();
        phase = "launch";
        if (!task.launchAndReturnError(errorSlot)) {
            phase = "refused";
            throw new OperationError(message("engineLaunchFailed"));
        }
        return child;
    } catch (error) {
        throw new ChildStartError(error, phase, releaseStartup(undo));
    }
}

module.exports = { ChildStartError, startChild };
