"use strict";
const { inspectModule } = require("../ports/inspect-module.cjs");

const assert = require("node:assert/strict");
const test = require("node:test");
const { PAINT_SECONDS, paint, show, hide, closeWindow, setFrame, setHidden } = inspectModule(require.resolve("../../../src/finder/quick-action/panel.js"),
    ["PAINT_SECONDS", "paint", "show", "hide", "closeWindow", "setFrame", "setHidden"]);
const { TRACK_RECT } = inspectModule(require.resolve("../../../src/finder/quick-action/panel.js"), ["TRACK_RECT"]);
const { createFakeObjC } = require("../ports/fake-objc.cjs");

function panelOf(ns) {
    return ns.NSPanel.alloc.initWithContentRectStyleMaskBackingDefer(
        TRACK_RECT,
        0,
        0,
        false
    );
}

test("the panel is ordered front without being activated", () => {
    // orderFrontRegardless, never activateIgnoringOtherApps: this process is
    // not frontmost and must not become frontmost to say what it is doing.
    const { ns } = createFakeObjC();
    const panel = panelOf(ns);

    show(panel);

    assert.deepEqual(panel.done, ["orderFrontRegardless"]);
});

test("drawing is synchronous, and then the run loop is pumped once", () => {
    // -[NSWindow display] draws now rather than marking the view dirty and
    // waiting for a pass that may never come, because nothing here returns to
    // a run loop between one shell command and the next.
    const { ns, state } = createFakeObjC();
    const panel = panelOf(ns);

    paint(ns, panel);

    assert.deepEqual(panel.done, ["display"]);
    assert.equal(state.pumped.length, 1);
    assert.equal(
        state.pumped[0].mode,
        "NSModalPanelRunLoopMode",
        "not the default mode, which is where another Apple Event would arrive"
    );
    assert.equal(state.pumped[0].until.seconds, PAINT_SECONDS);
});

test("the pump is bounded, and short enough to disappear into a conversion", () => {
    assert.ok(PAINT_SECONDS > 0, "a pump of nothing composites nothing");
    assert.ok(PAINT_SECONDS <= 0.05, `${PAINT_SECONDS}s per report is too long`);
});

test("hiding and closing are two different things", () => {
    // A paused report is hidden and comes back. A closed one does not.
    const { ns } = createFakeObjC();
    const panel = panelOf(ns);

    hide(panel);
    closeWindow(panel);

    assert.deepEqual(panel.done, ["orderOut:null", "close"]);
});

test("a box is resized by its frame and shown by its flag", () => {
    const { ns } = createFakeObjC();
    const box = ns.NSBox.alloc.initWithFrame(TRACK_RECT);

    setFrame(ns, box, { ...TRACK_RECT, width: 7 });
    assert.equal(box.frame.width, 7);

    setHidden(box, true);
    assert.equal(box.hidden, true);
    setHidden(box, false);
    assert.equal(box.hidden, false);
});

test("a waiting event is delivered before painting, and none waiting is fine", () => {
    const { ns } = createFakeObjC();
    const app = ns.NSApplication.sharedApplication;
    const sent = [];
    app.sendEvent = (event) => sent.push(event);
    const event = { isNil: () => false };
    const dequeued = [];
    for (const waiting of [event, { isNil: () => true }, null]) {
        app.nextEventMatchingMaskUntilDateInModeDequeue = (...args) => { dequeued.push(args.at(-1)); return waiting; };
        paint(ns, panelOf(ns));
    }
    assert.deepEqual(sent, [event]);
    assert.deepEqual(dequeued, [true, true, true], "an event taken and not dequeued would be taken again");
});
