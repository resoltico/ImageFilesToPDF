"use strict";
const { inspectModule } = require("../ports/inspect-module.cjs");

const assert = require("node:assert/strict");
const test = require("node:test");
const loaded = {};
test.before(() => {
    Object.assign(loaded, inspectModule(require.resolve("../../../src/finder/quick-action/main.js"), ["progressObserver"]));
});

test("Finder renders structured progress with core wording", () => {
    const events = [];
    const observer = loaded.progressObserver(() => ({
        start: (total) => events.push(["start", total]),
        report: (...fields) => events.push(fields),
        poll: () => events.push(["poll"])
    }));

    observer.progress({ type: "progress", phase: "progressPreparing", done: 0, total: 4, images: 3, detail: { index: 1, total: 3, name: "first.png" } });
    assert.equal(observer.stopped(), false);

    observer.stopped();
    observer.progress({ type: "progress", phase: "progressCreatingPdf", done: 3, total: 4, images: 3 });
    observer.stopped();

    assert.deepEqual(events, [
        ["start", 4],
        [0, "Preparing", "1 of 3 — first.png"],
        ["poll"],
        ["poll"],
        [3, "Creating PDF", ""],
        ["poll"]
    ]);
});

test("idle polling stays paused until a new progress event arrives after a modal", () => {
    const steps = [];
    const observer = loaded.progressObserver(() => ({
        start: () => steps.push("start"), report: (done) => steps.push(done),
        pause: () => steps.push("pause"), poll: () => steps.push("poll")
    }));
    observer.progress({ phase: "progressPreparing", done: 0, total: 2 });
    observer.pause();
    observer.stopped();
    observer.progress({ phase: "progressPreparing", done: 0, total: 2 });
    observer.stopped();
    assert.deepEqual(steps, ["start", 0, "pause", 0, "poll"]);
});

test("identical visible progress does not repaint, and each changed field still does", () => {
    const paints = [];
    const observer = loaded.progressObserver(() => ({
        start: (total) => paints.push(["total", total]), report: (...fields) => paints.push(fields)
    }));
    const preparing = { phase: "progressPreparing", done: 0, total: 2, detail: { index: 1, total: 2, name: "a.png" } };
    observer.progress(preparing);
    observer.progress({ ...preparing });
    observer.progress({ ...preparing, detail: { ...preparing.detail, name: "b.png" } });
    observer.progress({ ...preparing, detail: undefined });
    observer.progress({ ...preparing, detail: undefined, phase: "progressSavingPdf" });
    observer.progress({ ...preparing, detail: undefined, phase: "progressSavingPdf", done: 1 });
    observer.progress({ ...preparing, detail: undefined, phase: "progressSavingPdf", done: 1, total: 3 });
    assert.deepEqual(paints, [["total", 2], [0, "Preparing", "1 of 2 — a.png"], [0, "Preparing", "1 of 2 — b.png"],
        [0, "Preparing", ""], [0, "Saving PDF", ""], [1, "Saving PDF", ""], ["total", 3], [1, "Saving PDF", ""]]);
});

test("Finder records panel factory failures and continues accepting engine progress", () => {
    for (const fault of [new TypeError("broken factory"), null]) {
        const observer = loaded.progressObserver(() => {
            throw fault;
        });
            observer.progress({ type: "progress", phase: "progressPreparing", done: 0, total: 1, images: 1 });
        assert.equal(observer.stopped(), false);
        observer.close();
        assert.deepEqual(observer.diagnostics, [{ code: "observer-fault", message: String(fault), stack: fault?.stack ?? "" }]);
    }
});
