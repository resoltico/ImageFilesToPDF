"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");
const { isFileIOError, useFileHandle } = require("../../../src/engine/file-handles.js");
const { OperationError, UserCanceled } = require("../../../src/core/errors.js");

const file = "/capture/photo.png";
const stage = "capture";
const busy = Object.assign(new Error("Native file is busy."), { code: "EBUSY" });
const unknown = Object.assign(new Error("Unexpected native fault."), { code: "UNEXPECTED" });

test("known read and write failures are ordinary and cancellation remains separate", () => {
    assert.equal(isFileIOError(busy), true);
    assert.equal(isFileIOError({ code: "ENOSPC" }), true);
    assert.equal(isFileIOError(unknown), false);
    assert.equal(isFileIOError(Object.assign(new UserCanceled(), { code: "EBUSY" })), false);
});

test("a handle closes on success and a successful close preserves the original failure", async () => {
    let closed = 0;
    const handle = { close() { closed += 1; } };
    assert.equal(await useFileHandle(handle, file, stage, () => {
        assert.equal(closed, 0);
        return "copied";
    }), "copied");
    await assert.rejects(() => useFileHandle(handle, file, stage, () => { throw busy; }), (error) => error === busy);
    await assert.rejects(() => useFileHandle(handle, file, stage, () => Promise.reject(unknown)), (error) => error === unknown);
    assert.equal(closed, 3);
});

test("a failed close retains its own issue alongside any primary failure", async () => {
    const failure = new Error("Close failed.");
    const defined = new OperationError("Permission refused.", { issues: [{ code: "unreadable", stage, message: "Permission refused." }] });
    const handle = { close() { throw failure; } };
    for (const [primary, expected] of [[null, []], [busy, ["operation"]], [unknown, ["fault"]], [defined, ["unreadable"]]]) {
        await assert.rejects(() => useFileHandle(handle, file, stage, () => {
            if (primary) { throw primary; }
        }), (error) => {
            const { issues } = error;
            assert.deepEqual(issues.map(({ code }) => code), [...expected, "cleanup"]);
            assert.equal(issues.at(-1).message, failure.message);
            assert.equal(issues.at(-1).diagnostic.path, file);
            assert.equal(error.cause, primary ?? undefined);
            return true;
        });
    }
});
