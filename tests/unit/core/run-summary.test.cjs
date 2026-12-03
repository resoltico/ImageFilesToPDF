"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { summarizeRun } = require("../../../src/core/run-summary.js");
const { runOutcome } = require("../../../src/core/outcomes.js");
const saved = (output = "/out/a.pdf") => ({ state: "saved", sources: ["/a.png"], pages: 1, issues: [], output });

test("consented refusals do not change a fully saved GUI headline", () => {
    const rejected = [{ path: "/bad.gif", reason: "unsupported" }];
    const outcome = { ...runOutcome([saved(), saved("/out/b.pdf"), saved("/other/c.pdf")], rejected), reviewed: true };
    const summary = summarizeRun(outcome);
    assert.equal(outcome.state, "incomplete");
    assert.equal(summary.kind, "all-saved");
    assert.deepEqual(summary.counts, { saved: 3, recovered: 0, failed: 0, canceled: 0, "not-started": 0 });
    assert.deepEqual(summary.saved, [
        { folder: "/out/", outputs: [{ path: "/out/a.pdf", name: "a.pdf", sources: ["/a.png"] }, { path: "/out/b.pdf", name: "b.pdf", sources: ["/a.png"] }] },
        { folder: "/other/", outputs: [{ path: "/other/c.pdf", name: "c.pdf", sources: ["/a.png"] }] }
    ]);
    assert.deepEqual(summary.refusals, rejected);
});

test("summary distinguishes invalid, empty, stopped, failed and partially saved runs", () => {
    assert.equal(summarizeRun({ ...runOutcome(), state: "invalid-request" }).kind, "invalid");
    assert.equal(summarizeRun(runOutcome()).kind, "nothing-to-convert");
    const failed = { state: "failed", sources: ["/first.png", "/bad.png"], issues: [{ source: "/bad.png", message: "damaged" }] };
    const recovered = { state: "recovered", sources: ["/kept.png"], recovery: "/Downloads/kept.pdf", issues: [{ message: "destination unavailable" }] };
    const summary = summarizeRun(runOutcome([saved(), failed, recovered], [], [{ message: "run fault" }, { source: "/run.png", message: "named fault" }]));
    assert.equal(summary.kind, "some-saved");
    assert.deepEqual(summary.failures, [{ source: "/bad.png", message: "damaged" }]);
    assert.deepEqual(summary.problems, [{ source: "", message: "run fault" }, { source: "/run.png", message: "named fault" }]);
    assert.deepEqual(summary.recoveries, [{ location: "/Downloads/kept.pdf", sources: ["/kept.png"], cause: { message: "destination unavailable" } }]);
    assert.equal(summarizeRun(runOutcome([failed])).kind, "none-saved");
    assert.equal(summarizeRun(runOutcome([{ ...saved(), issues: [{ message: "saved reporting fault" }] }])).kind, "some-saved");
    const stopped = summarizeRun(runOutcome([saved(), { state: "canceled", sources: ["/stop.png"], issues: [{ code: "canceled" }] }, { state: "not-started", sources: ["/later.png"], issues: [] }], [], [{ code: "canceled" }, { code: "no-images" }]));
    assert.equal(stopped.kind, "stopped");
    assert.equal(stopped.notStarted, 1);
    assert.deepEqual(stopped.failures, []);
});

test("refusals without interactive review keep saved documents from looking like a complete run", () => {
    const result = runOutcome([saved()], [{ path: "/in/no.png", code: "unreadable" }]);
    assert.equal(summarizeRun(result).kind, "some-saved");
    assert.equal(summarizeRun({ ...result, reviewed: true }).kind, "all-saved");
});

test("a fatal failure leaves an earlier save and reports later unattempted documents without claiming Stop", () => {
    const failure = { state: "failed", sources: ["/bad.png"], fatal: true, issues: [{ code: "cleanup", message: "Failed cleanup." }] };
    const summary = summarizeRun(runOutcome([saved(), failure, { state: "not-started", sources: ["/later.png"], issues: [] }]));
    assert.equal(summary.kind, "some-saved");
    assert.equal(summary.counts.saved, 1);
    assert.equal(summary.notStarted, 1);
    assert.deepEqual(summary.failures, [{ source: "/bad.png", message: "Failed cleanup." }]);
});

test("run-level failures remain errors even without documents or after every save", () => {
    const fault = {code: "setup", message: "Required tools are unavailable."};
    assert.equal(summarizeRun(runOutcome([], [], [fault])).kind, "none-saved");
    assert.equal(summarizeRun(runOutcome([saved()], [], [fault])).kind, "some-saved");
    assert.equal(summarizeRun({ ...runOutcome(), state: "canceled" }).kind, "stopped");
});

test("one saved PDF with an issue makes the run some-saved, not all-saved", () => {
    const issue = { code: "cleanup", stage: "cleanup", message: "Temporary files could not be removed." };
    const run = runOutcome([saved("/out/a.pdf"), { ...saved("/out/b.pdf"), issues: [issue] }]);
    assert.equal(summarizeRun(run).kind, "some-saved");
});

test("an outcome state outside the declared kinds is refused, not summarized", () => {
    const outcome = { ...runOutcome([saved()], []), state: "unheard-of" };
    assert.throws(() => summarizeRun(outcome), /^Error: Unknown run outcome: unheard-of$/u);
});

test("a run with no documents and other issues saved nothing", () => {
    const outcome = runOutcome([], [], [{ code: "fault", stage: "execution", params: {}, message: "Broken." }]);
    assert.equal(summarizeRun(outcome).kind, "none-saved");
});
