"use strict";

const { message } = require("../core/messages.js");
const { OperationError } = require("../core/errors.js");

const READY = "R";
const STARTUP_SECONDS = 10;
const POLL_SECONDS = 0.05;

function acknowledgeStartup(ns) {
    const output = ns.NSFileHandle.fileHandleWithStandardOutput;
    output.writeData(ns(READY).dataUsingEncoding(ns.NSUTF8StringEncoding));
    // eslint-disable-next-line no-unused-expressions -- Native zero-argument selector.
    output.closeFile;
}

function awaitStartup(ns, handle) {
    const center = ns.NSNotificationCenter.defaultCenter;
    let pending = false;
    const callback = ObjC.block(["void", ["id"]], () => { pending = true; });
    const token = center.addObserverForNameObjectQueueUsingBlock(ns.NSFileHandleDataAvailableNotification, handle, ns(), callback);
    try {
        // eslint-disable-next-line no-unused-expressions -- Arm the native one-shot notification.
        handle.waitForDataInBackgroundAndNotify;
        const uptime = () => Number(ns.NSProcessInfo.processInfo.systemUptime);
        const deadline = uptime() + STARTUP_SECONDS;
        while (uptime() < deadline) {
            if (pending) { break; }
            ns.NSRunLoop.currentRunLoop.runUntilDate(ns.NSDate.dateWithTimeIntervalSinceNow(POLL_SECONDS));
        }
        if (pending) {
            const text = ns.NSString.alloc.initWithDataEncoding(handle.availableData, ns.NSUTF8StringEncoding);
            if (ObjC.unwrap(text) === READY) { return; }
        }
        throw new OperationError(message("finderScriptNotReady"));
    } finally { center.removeObserver(token); }
}

module.exports = { acknowledgeStartup, awaitStartup };
