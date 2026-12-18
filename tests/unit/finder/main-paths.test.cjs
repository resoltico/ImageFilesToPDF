"use strict";
const { previewContext } = require("../ports/preview-context.cjs");

/*
 * The Finder controller's own decisions, with every port a stand-in: when
 * a run is reported, and how a missing tool is
 * offered for choosing until a run no longer needs one.
 */

const assert = require("node:assert/strict");
const test = require("node:test");
const { inspectModule } = require("../ports/inspect-module.cjs");
const { createFoundation, withFoundation } = require("../ports/fake-foundation.cjs");
const { UserCanceled, OperationError } = require("../../../src/core/errors.js");
const { runQuickAction } = require("../../../src/finder/quick-action/main.js");
const MAIN = require.resolve("../../../src/finder/quick-action/main.js");
const loaded = {};
test.before(() => {
    Object.assign(loaded, inspectModule(MAIN, ["runQuickAction", "finder", "progressObserver"]));
});


const completeRun = () => ({ state: "complete", documents: [], rejected: [], issues: [], diagnostics: [] });
const missingNode = () => ({ state: "setup-failed", documents: [], rejected: [],
    issues: [{ code: "runtime-unavailable", stage: "setup", params: {}, message: "Node is missing." }], diagnostics: [] });

function ports(overrides = {}, diagnostics = []) {
    const events = [];
    const reports = [];
    return {
        events, reports,
        application: () => "app",
        openProgress: () => ({ diagnostics, pause: () => events.push("pause"), close: () => events.push("close"), progress: () => undefined, stopped: () => false }),
        review: () => events.push("review"),
        settings: () => { events.push("settings"); return {}; },
        noImages: (app, rejected) => { events.push(["noImages", rejected]); return "no images"; },
        result: (app, report) => { events.push(["result", report.state]); reports.push(report); return undefined; },
        runEngine: () => completeRun(),
        ...overrides
    };
}

test("the production ports are the application, and the engine with the embedded bundle", () => {
    const saved = globalThis.Application;
    globalThis.Application = { currentApplication: () => ({}) };
    try { assert.deepEqual(loaded.finder.application(), { includeStandardAdditions: true }); }
    finally { globalThis.Application = saved; }
    // No Node in a bare Foundation: the engine is not reached, and that is said.
    assert.throws(() => withFoundation(createFoundation(), () => loaded.finder.runEngine(["/a.png"], {}, {})),
        (error) => error instanceof OperationError && error.issues.length === 1 && error.issues[0].code === "runtime-unavailable");
    // A chosen Node is passed on, and named when it does not qualify.
    assert.throws(() => withFoundation(createFoundation(), () => loaded.finder.runEngine(["/a.png"], {}, { node: "/chosen/node" })),
        (error) => error.issues.length === 2);
});

test("the production ports are used when none are given", () => {
    const saved = globalThis.Application;
    const unavailable = new Error("no application");
    globalThis.Application = { currentApplication() { throw unavailable; } };
    try { assert.throws(() => loaded.runQuickAction(["/a.png"]), (error) => error === unavailable); }
    finally { globalThis.Application = saved; }
});

test("a canceled or empty-handed run says nothing; a run with documents is reported", () => {
    const quiet = ports({ runEngine: () => ({ ...completeRun(), state: "canceled" }) });
    assert.equal(loaded.runQuickAction(["/a.png"], quiet), undefined);
    assert.deepEqual(quiet.events, ["close"]);
    const kept = ports({ runEngine: () => ({ ...completeRun(), state: "canceled", documents: [{}] }) });
    loaded.runQuickAction(["/a.png"], kept);
    assert.deepEqual(kept.events, ["close", ["result", "canceled"]]);
    const canceled = ports({ runEngine() { throw new UserCanceled(); } });
    assert.equal(loaded.runQuickAction(["/a.png"], canceled), undefined);
    assert.deepEqual(canceled.events, ["close"]);
});

test("a failure is reported as a failed run, carrying what the engine had done", () => {
    const outcome = completeRun();
    const failing = ports({ runEngine() { throw new OperationError("engine failed", { outcome }); } });
    loaded.runQuickAction(["/a.png"], failing);
    assert.deepEqual(failing.events, ["close", ["result", "incomplete"]]);
    const odd = ports({
        // eslint-disable-next-line no-throw-literal -- A host bridge may throw null.
        runEngine() { throw null; },
        executableMemory: () => ({ recalled: {}, diagnostics: ["memory"], remember: () => undefined })
    });
    loaded.runQuickAction(["/a.png"], odd);
    assert.equal(odd.reports[0].issues.length, 1);
    // A run that threw is still a receipt of the run, carrying what was remembered.
    assert.ok(odd.reports[0].diagnostics.includes("memory"));
});

test("a host fault opening the conversion form closes progress and reports the failure", () => {
    const fixture = ports({
        // eslint-disable-next-line no-throw-literal -- A host bridge may throw null.
        conversionForm() { throw null; },
        runEngine() { assert.fail("The engine started after the form failed."); }
    });
    runQuickAction(["/a.png"], fixture);
    assert.deepEqual(fixture.events, ["close", ["result", "setup-failed"]]);
    assert.equal(fixture.reports[0].issues[0].stage, "setup");
});

test("a tool chooser failure reports a recovered document as well as the fault", () => {
    const document = { state: "recovered", recovery: "/Downloads/Recovered.pdf", issues: [] };
    const outcome = { ...completeRun(), documents: [document] };
    const fixture = ports({
        chooseExecutable() { throw new OperationError("tool chooser failed", { outcome }); },
        runEngine: missingNode
    });
    runQuickAction(["/a.png"], fixture);
    assert.deepEqual(fixture.events, ["pause", "close", ["result", "incomplete"]]);
    assert.deepEqual(fixture.reports[0].documents, [document]);
    assert.equal(fixture.reports[0].issues[0].message, "tool chooser failed");
});

test("what the panel and the remembered tools recorded goes into the report", () => {
    const plain = ports({}, ["panel"]);
    loaded.runQuickAction(["/a.png"], plain);
    assert.deepEqual(plain.reports[0].diagnostics, ["panel"]);
    const remembering = ports({ executableMemory: () => ({ recalled: {}, diagnostics: ["memory"], remember: () => undefined }) }, ["panel"]);
    loaded.runQuickAction(["/a.png"], remembering);
    assert.deepEqual(remembering.reports[0].diagnostics, ["memory", "panel"]);
});

test("a run that throws for want of a tool still offers the choice", () => {
    const runs = [];
    const choosing = ports({
        chooseExecutable: (app, name) => `/chosen/${name}`,
        runEngine(items, hooks, chosen) {
            runs.push(chosen.node);
            if (runs.length === 1) { throw new OperationError("no node", { issues: missingNode().issues }); }
            return completeRun();
        }
    });
    loaded.runQuickAction(["/a.png"], choosing);
    assert.deepEqual(runs, [undefined, "/chosen/node"]);
});

test("no images is its own report, and a canceled result report stays silent", () => {
    const none = ports({ runEngine: () => ({ ...completeRun(), issues: [{ code: "no-images" }], rejected: ["r"] }) });
    assert.equal(loaded.runQuickAction([], none), "no images");
    assert.deepEqual(none.events.at(-1), ["noImages", { state: "complete", documents: [], rejected: ["r"], issues: [{ code: "no-images" }], diagnostics: [] }]);
    assert.equal(loaded.runQuickAction([], ports({ result() { throw new UserCanceled(); } })), undefined);
});

test("settings asked again without a context keep the last one", () => {
    const asked = [];
    loaded.runQuickAction(["/a.png"], ports({
        settings: (app, context, { problems }) => { asked.push([context.count, problems]); return {}; },
        runEngine(items, hooks) {
            hooks.settings(previewContext(2));
            hooks.settings(undefined, ["bad"]);
            hooks.review(previewContext(2));
            return completeRun();
        }
    }));
    assert.deepEqual(asked, [[2, undefined], [2, ["bad"]]]);
});

test("the panel is paused before each question", () => {
    const asking = ports({ runEngine(items, hooks) { hooks.review({}); hooks.settings({}); return completeRun(); } });
    loaded.runQuickAction(["/a.png"], asking);
    assert.deepEqual(asking.events.slice(0, 4), ["pause", "review", "pause", "settings"]);
});

test("a missing tool is chosen and remembered until the run no longer needs it", () => {
    const remembered = [];
    const runs = [];
    const choosing = ports({
        executableMemory: () => ({ recalled: { vips: "/v" }, diagnostics: ["memory"], remember: (name, path) => remembered.push([name, path]) }),
        chooseExecutable: () => "/n/node",
        runEngine(items, hooks, chosen) { runs.push({ ...chosen }); return runs.length === 1 ? missingNode() : completeRun(); }
    });
    loaded.runQuickAction(["/a.png"], choosing);
    assert.deepEqual(runs, [{ vips: "/v" }, { vips: "/v", node: "/n/node" }]);
    assert.deepEqual(remembered, [["node", "/n/node"]]);
    assert.ok(choosing.events.includes("pause"));
});

test("declining to choose ends the run quietly, and without memory nothing is remembered", () => {
    let attempts = 0;
    const declined = ports({ chooseExecutable: () => undefined, runEngine() {
        attempts += 1;
        assert.equal(attempts, 1, "The engine retried after the tool chooser was canceled.");
        return missingNode();
    } });
    assert.equal(loaded.runQuickAction(["/a.png"], declined), undefined);
    assert.equal(attempts, 1);
    assert.deepEqual(declined.events, ["pause", "close"]);
    const runs = [];
    const forgetful = ports({ chooseExecutable: () => "/n/node", runEngine(items, hooks, chosen) { runs.push(chosen.node); return runs.length === 1 ? missingNode() : completeRun(); } });
    loaded.runQuickAction(["/a.png"], forgetful);
    assert.deepEqual(runs, [undefined, "/n/node"]);
    // Without a chooser a missing tool is simply reported.
    const reported = ports({ runEngine: missingNode });
    loaded.runQuickAction(["/a.png"], reported);
    assert.deepEqual(reported.events.at(-1), ["result", "setup-failed"]);
});

test("the progress panel's own failures are recorded once, and Stop from it is honoured", () => {
    let closed = 0;
    const faulty = loaded.progressObserver(() => ({
        start() { throw new Error("start failed"); },
        pause() { throw new Error("unreachable"); },
        close() { closed += 1; throw new Error("close failed"); }
    }));
    faulty.progress({ type: "progress", phase: "Reading", done: 0, total: 1 });
    faulty.pause();
    faulty.close();
    assert.equal(closed, 1);
    assert.deepEqual(faulty.diagnostics.map(({ message }) => message), ["Error: start failed", "Error: close failed"]);
    const stopping = loaded.progressObserver(() => ({ pause() { throw new UserCanceled(); } }));
    stopping.pause();
    assert.equal(stopping.stopped(), true);
    const paused = [];
    loaded.progressObserver(() => ({ pause: () => paused.push(true) })).pause();
    assert.deepEqual(paused, [true]);
});

test("nothing is drawn before the first progress, nor once Stop is asked", () => {
    const reports = [];
    let stopping = false;
    const observer = loaded.progressObserver(() => ({
        start: () => undefined,
        report: (...fields) => reports.push(fields),
        poll() { if (stopping) { throw new UserCanceled(); } }
    }));
    observer.stopped();
    assert.deepEqual(reports, [], "there is no progress to render yet");
    observer.progress({ type: "progress", phase: "Reading", done: 1, total: 2 });
    stopping = true;
    assert.equal(observer.stopped(), true);
    observer.progress({ type: "progress", phase: "Reading", done: 2, total: 2 });
    assert.equal(observer.stopped(), true);
    assert.deepEqual(reports, [[1, "Reading", ""]]);
});


test("the Finder saves only an explicit acceptance and retains the previous submission across retries", () => {
    const first = { quality: 61 };
    const final = { quality: 83 };
    const persisted = [];
    const fixture = ports({
        runEngine(items, hooks) {
            assert.equal(hooks.settings({ count: 2 }), first);
            assert.deepEqual(persisted, []);
            assert.equal(hooks.settings(undefined, [{ field: "quality" }]), final);
            assert.deepEqual(persisted, []);
            hooks.acceptSettings(final);
            return completeRun();
        },
        settings(app, context, { previous, problems, onAccept }) {
            assert.equal(context.count, 2);
            if (problems) { assert.equal(previous, first); return final; }
            assert.equal(previous, null);
            onAccept((accepted) => persisted.push(accepted));
            return first;
        }
    });
    loaded.runQuickAction(["/input.png"], fixture);
    assert.deepEqual(persisted, [final]);
});

test("stopping reports a progress surface that failed to close", () => {
    const progress = loaded.progressObserver(() => ({
        close() { throw new Error("could not close"); }
    }));
    const fixture = ports({ openProgress: () => progress, runEngine: () => ({ ...completeRun(), state: "canceled" }) });
    loaded.runQuickAction(["/input.png"], fixture);
    assert.equal(fixture.reports[0]?.state, "canceled");
    assert.deepEqual(fixture.reports[0].diagnostics.map(({ message }) => message), ["Error: could not close"]);
});

test("canceling before an engine result retains an independent progress failure", () => {
    const progress = loaded.progressObserver(() => ({
        close() { throw new Error("could not close"); }
    }));
    const fixture = ports({ openProgress: () => progress, conversionForm() { throw new UserCanceled(); } });
    loaded.runQuickAction(["/input.png"], fixture);
    assert.equal(fixture.reports[0]?.state, "canceled");
    assert.deepEqual(fixture.reports[0].diagnostics.map(({ message }) => message), ["Error: could not close"]);
});

test("a canceled run with an independent transport issue reports the failure", () => {
    const issue = { code: "protocol", stage: "transport", message: "The connection was lost." };
    const fixture = ports({ runEngine: () => ({ ...completeRun(), state: "canceled", issues: [issue] }) });
    loaded.runQuickAction(["/input.png"], fixture);
    assert.deepEqual(fixture.events, ["close", ["result", "canceled"]]);
});

test("an acceptance has no preference effect when a settings view supplies no save callback", () => {
    const fixture = ports({ runEngine(items, hooks) {
        hooks.settings({ count: 1 });
        hooks.acceptSettings({ quality: 80 });
        return completeRun();
    } });
    loaded.runQuickAction(["/input.png"], fixture);
    assert.deepEqual(fixture.events.at(-1), ["result", "complete"]);
});

test("the controller wires one form to settings, exact destination and the engine preview", () => {
    const values = { mode: "combined" };
    const exact = { kind: "file", path: "/case/one.pdf" };
    const issues = [{ code: "output-exists" }];
    const plan = { documents: [] };
    const editor = {
        present(bridge, spec, problems) {
            assert.deepEqual([bridge, spec, problems], ["AppKit", "spec", issues]);
            return { destination: exact };
        },
        destination() { return exact; },
        preview(candidate, problems) { assert.deepEqual([candidate, problems], [plan, issues]); return false; }
    };
    const entry = ports({
        conversionForm: () => editor,
        settings(app, context, { present }) {
            assert.equal(context.destinationReview, true);
            assert.deepEqual(present("AppKit", "spec"), { destination: exact });
            return values;
        },
        runEngine(items, hooks) {
            assert.equal(hooks.settings({ count: 1 }, issues), values);
            assert.equal(hooks.destination(values), exact);
            assert.equal(hooks.preview(plan, issues), false);
            return completeRun();
        }
    });
    loaded.runQuickAction(["/a.png"], entry);
    assert.deepEqual(entry.events, ["pause", "close", ["result", "complete"]]);
});
