"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { runOutcome } = require("../../../src/core/outcomes.js");
const loaded = {};
test.before(() => {
    Object.assign(loaded,
        require("../../../src/core/run-summary.js"),
        require("../../../src/finder/quick-action/completion.js"),
        require("../../../src/core/run-report.js"));
});

const saved = { state: "saved", sources: ["/a/one.png"], pages: 1, output: "/a/one.pdf", issues: [] };
const recovered = { state: "recovered", sources: ["/b/two.png"], pages: 1, recovery: "/Downloads/two.pdf", issues: [] };
const failed = { state: "failed", sources: ["/c/three.png"], pages: 0, issues: [{ code: "damaged", message: "damaged", diagnostic: { command: "vips copy" } }] };

function headlineOf(documents) {
    return loaded.headline(loaded.summarizeRun(runOutcome(documents)));
}

test("a recovered PDF is never reported as nothing created", () => {
    assert.equal(headlineOf([recovered]),
        "Finished with issues.\n1 PDF could not be saved where it was meant to go and was kept elsewhere; the location is below.");
    assert.equal(headlineOf([saved, recovered, { ...recovered, recovery: "/Downloads/four.pdf" }]),
        "Finished with issues.\nCreated 1 PDF. 2 PDFs could not be saved where they were meant to go and were kept elsewhere; the location is below.");
});

test("an incomplete run finishes with issues and a complete one only counts", () => {
    assert.equal(headlineOf([saved]), "Created 1 PDF.");
    assert.equal(headlineOf([failed]), "Finished with issues.\nNo PDF was created.");
    assert.equal(headlineOf([saved, { ...failed, state: "not-started", issues: [] }]), "Finished with issues.\nCreated 1 PDF.");
});

// Paged dialogs stand in for the native alert: with no AppKit bridge, each answer is a button name.
function scriptedApp(answers) {
    const seen = [];
    return { seen, displayDialog(message, options) {
        assert.ok(answers.length, "The completion dialog reopened after the last scripted answer.");
        seen.push({ message, options });
        return { buttonReturned: answers.shift() };
    } };
}

test("Show in Finder reveals every saved and recovered PDF", () => {
    const app = scriptedApp(["Show in Finder"]);
    const revealed = [];
    loaded.showCompletion(app, runOutcome([saved, recovered]), (paths) => revealed.push(paths));
    assert.deepEqual(revealed, [["/a/one.pdf", "/Downloads/two.pdf"]]);
    assert.ok(app.seen[0].options.buttons.includes("Show in Finder"), "fallback pagination retains the reveal action");
});

test("Show in Finder appears for saved PDFs alone and not when nothing exists", () => {
    const withSaved = scriptedApp(["OK"]);
    loaded.showCompletion(withSaved, runOutcome([saved]), () => assert.fail("OK must not reveal"));
    assert.deepEqual(withSaved.seen[0].options.buttons, ["Show in Finder", "OK"]);
    const none = scriptedApp(["OK"]);
    loaded.showCompletion(none, runOutcome([{ ...failed, issues: [{ code: "damaged", message: "damaged" }] }]));
    assert.deepEqual(none.seen[0].options.buttons, ["OK"]);
});

test("Details returns to the summary with Back until the summary is dismissed", () => {
    const app = scriptedApp(["Details", "Back", "Details", "Back", "Show in Finder"]);
    const revealed = [];
    loaded.showCompletion(app, runOutcome([saved, failed]), (paths) => revealed.push(paths));
    assert.equal(app.seen.length, 5);
    assert.deepEqual(app.seen[0].options.buttons, ["Show in Finder", "Details", "OK"]);
    assert.deepEqual(app.seen[1].options.buttons, ["Back"]);
    assert.match(app.seen[1].message, /^code: damaged$/mu);
    assert.match(app.seen[1].message, /command: vips copy/u);
    assert.deepEqual(app.seen[2].options.buttons, app.seen[0].options.buttons, "the summary comes back unchanged");
    assert.deepEqual(revealed, [["/a/one.pdf"]]);
});

test("OK on the summary after Details ends the run without revealing", () => {
    const app = scriptedApp(["Details", "Back", "OK"]);
    loaded.showCompletion(app, runOutcome([saved, failed]), () => assert.fail("OK must not reveal"));
    assert.equal(app.seen.length, 3);
});


test("unsupported-content loader evidence appears in completion Details", () => {
    const app = scriptedApp(["Details", "Back", "OK"]);
    const rejected = [{ path: "/a/misnamed.png", code: "unsupported-content", stage: "inspection",
        reason: "This file's content is not a supported still image; use JPEG, PNG, HEIC, TIFF, WebP or AVIF.", diagnostic: { loader: "gifload" } }];
    loaded.showCompletion(app, runOutcome([], rejected));
    assert.match(app.seen[1].message, /loader: gifload/u);
    assert.doesNotMatch(app.seen[0].message, /gifload/u);
});

test("a plain stop offers no empty technical Details", () => {
    const app = scriptedApp(["OK"]);
    const stopped = { state: "canceled", sources: ["/a.jpg"], pages: 0,
        issues: [{ code: "canceled", stage: "preparation", diagnostic: { command: "", stack: "private stack" } }] };
    loaded.showCompletion(app, runOutcome([stopped]));
    assert.deepEqual(app.seen[0].options.buttons, ["OK"]);
    assert.match(app.seen[0].message, /^Stopped\. No PDF was created\./u);
});

test("Details omits empty values and keeps meaningful zero and false values", () => {
    const app = scriptedApp(["Details", "Back", "OK"]);
    const issue = { code: "damaged", stage: "preparation", message: "Damaged.", diagnostic: {
        command: "", empty: null, spacing: " \r\n", stack: "private stack", attempt: 0, retriable: false, nested: { empty: "", value: "useful" }
    } };
    loaded.showCompletion(app, runOutcome([{ ...failed, issues: [issue] }]));
    const detail = app.seen[1].message;
    assert.match(detail, /attempt: 0/u); assert.match(detail, /retriable: false/u); assert.match(detail, /nested: value: useful/u);
    assert.doesNotMatch(detail, /command:|empty:|spacing:|private stack/u);
});

test("Show in Finder selects the outputs in a Finder window", () => {
    const { inspectModule } = require("../ports/inspect-module.cjs");
    const { revealOutputs } = inspectModule(require.resolve("../../../src/finder/quick-action/completion.js"), ["revealOutputs"]);
    const host = { ObjC: globalThis.ObjC, $: globalThis.$ };
    const selected = [];
    const imported = [];
    const bridge = Object.assign((value) => ({ urls: value }), {
        NSURL: { fileURLWithPath: (path) => `file://${path}` },
        NSWorkspace: { sharedWorkspace: { activateFileViewerSelectingURLs: (urls) => selected.push(urls) } }
    });
    Object.assign(globalThis, { ObjC: { import: (name) => imported.push(name) }, $: bridge });
    try { revealOutputs(["/a.pdf", "/b.pdf"]); }
    finally { Object.assign(globalThis, host); }
    assert.deepEqual(imported, ["AppKit"]);
    assert.deepEqual(selected, [{ urls: ["file:///a.pdf", "file:///b.pdf"] }]);
});

test("technical details keep what explains a fault, drop stacks and blanks, and keep a stop only when it says something", () => {
    const { inspectModule } = require("../ports/inspect-module.cjs");
    const { technicalDetails } = inspectModule(require.resolve("../../../src/finder/quick-action/completion.js"), ["technicalDetails"]);
    const observed = { code: "observer-fault", stage: "observer", message: "panel", diagnostic: { message: "draw failed" } };
    const result = { issues: [], rejected: [], documents: [{ ...saved, issues: [] }, { ...saved, issues: [], diagnostics: [observed] }], diagnostics: [] };
    result.diagnostics.push(
        { code: "canceled", stage: "run" },
        { code: "canceled", stage: "run", note: "   " },
        { code: "canceled", note: "kept" },
        { code: "bare", stage: "run" },
        { code: "observer-fault", message: "a\rb\r\nc", stack: "at x", blank: " " }
    );
    assert.equal(technicalDetails(result), "code: canceled\nnote: kept\ncode: bare\nstage: run\ncode: observer-fault\nmessage: a\\u{d}b\\u{d}\\u{a}c\n" +
        "code: observer-fault\nstage: observer\nmessage: draw failed");
});

test("the technical details are headed as such in the native alert", () => {
    const { createFakeObjC } = require("../ports/fake-objc.cjs");
    const bridge = createFakeObjC({ responses: [1002, 1000, 1000] });
    const host = { ObjC: globalThis.ObjC, $: globalThis.$ };
    Object.assign(globalThis, { ObjC: bridge.objc, $: bridge.ns });
    try { loaded.showCompletion({}, runOutcome([failed]), () => undefined); }
    finally { Object.assign(globalThis, host); }
    assert.deepEqual(bridge.state.alerts[0].buttonControls.map(({ enabled }) => enabled), [true, false, true]);
    assert.equal(bridge.state.alerts[1].informativeText, "Technical details (selectable and copyable)");
});

test("saved and stopped alerts have the same slots with actions enabled only when available", () => {
    const { createFakeObjC } = require("../ports/fake-objc.cjs");
    const bridge = createFakeObjC({ responses: [1000, 1001] });
    const host = { ObjC: globalThis.ObjC, $: globalThis.$ };
    Object.assign(globalThis, { ObjC: bridge.objc, $: bridge.ns });
    try {
        loaded.showCompletion({}, runOutcome([saved]));
        loaded.showCompletion({}, runOutcome([], [], [{ code: "canceled", stage: "execution" }]),
            () => assert.fail("A disabled action cannot reveal paths."));
    } finally { Object.assign(globalThis, host); }
    const [savedAlert, stoppedAlert] = bridge.state.alerts;
    assert.deepEqual(savedAlert.buttons, ["OK", "Show in Finder", "Details"]);
    assert.deepEqual(stoppedAlert.buttons, savedAlert.buttons);
    assert.deepEqual(savedAlert.buttonControls.map(({ enabled }) => enabled), [true, true, false]);
    assert.deepEqual(stoppedAlert.buttonControls.map(({ enabled }) => enabled), [true, false, false]);
});
