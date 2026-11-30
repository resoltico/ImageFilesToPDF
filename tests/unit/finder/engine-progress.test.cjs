"use strict";
const { inspectModule } = require("../ports/inspect-module.cjs");

const assert = require("node:assert/strict");
const test = require("node:test");
const { progressObserver } = inspectModule(require.resolve("../../../src/finder/quick-action/main.js"), ["progressObserver"]);

test("Finder renders structured progress with core wording", () => {
    const events = [];
    const observer = progressObserver(() => ({
        start: (total) => events.push(["start", total]),
        report: (...fields) => events.push(fields)
    }));

    observer.progress({ type: "progress", phase: "progressPreparing", done: 0, total: 4, images: 3, detail: { index: 1, total: 3, name: "first.png" } });
    assert.equal(observer.stopped(), false);

    observer.stopped();
    observer.progress({ type: "progress", phase: "progressCreatingPdf", done: 3, total: 4, images: 3 });
    observer.stopped();

    assert.deepEqual(events, [
        ["start", 4],
        [0, "Preparing", "1 of 3 — first.png"],
        [0, "Preparing", "1 of 3 — first.png"],
        [3, "Creating PDF", ""]
    ]);
});

test("Finder records panel factory failures and continues accepting engine progress", () => {
    for (const fault of [new TypeError("broken factory"), null]) {
        const observer = progressObserver(() => {
            throw fault;
        });
            observer.progress({ type: "progress", phase: "progressPreparing", done: 0, total: 1, images: 1 });
        assert.equal(observer.stopped(), false);
        observer.close();
        assert.deepEqual(observer.diagnostics, [{ code: "observer-fault", message: String(fault), stack: fault?.stack ?? "" }]);
    }
});
