"use strict";
const assert = require("node:assert/strict");
const test = require("node:test");
const { conversation } = require("../../../src/finder-wire/session.js");

const event = (type) => ({ type, previewId: 1, issues: [] });
const accept = (session, type) => session.accept(event(type));

test("the conversation requires start, allows a retry before work, and settles once", () => {
    const session = conversation();
    assert.throws(() => accept(session, "start"), /out of order/u);
    accept(session, "hello");
    assert.throws(() => accept(session, "progress"), /out of order/u);
    for (const type of ["start", "review", "continue", "settings-needed", "settings", "settings-invalid", "settings", "preview", "create", "settings-accepted", "progress"]) {
        accept(session, type);
    }
    assert.throws(() => accept(session, "settings-invalid"), /out of order/u);
    accept(session, "work-closed");
    accept(session, "outcome");
    assert.equal(session.eof(), true);
    assert.throws(() => accept(session, "outcome"), /out of order/u);
});

test("progress cannot replace a pending review, and Stop suppresses its late reply", () => {
    const session = conversation();
    for (const type of ["hello", "start", "review"]) { accept(session, type); }
    assert.throws(() => accept(session, "progress"), /out of order/u);
    assert.equal(session.eof(), false);
    assert.equal(session.stopping, true);
    assert.throws(() => accept(session, "continue"), /out of order/u);
    accept(session, "work-closed");
    accept(session, "outcome");
});

test("each conversation state rejects messages from other phases", () => {
    const hello = ["hello"];
    const start = [...hello, "start"];
    const review = [...start, "review"];
    const reviewed = [...review, "continue"];
    const settings = [...reviewed, "settings-needed"];
    const submitted = [...settings, "settings"];
    const preview = [...submitted, "preview"];
    const created = [...preview, "create"];
    const revised = [...preview, "revise"];
    const working = [...created, "settings-accepted", "progress"];
    const known = ["hello", "start", "review", "continue", "cancel", "settings-needed",
        "settings", "settings-invalid", "preview", "create", "revise", "settings-revision", "settings-accepted", "progress", "stop", "work-closed", "outcome", "", "constructor"];
    for (const [prefix, allowed] of [
        [[], ["hello"]],
        [hello, ["start"]],
        [start, ["review", "settings-needed", "progress", "stop", "work-closed"]],
        [review, ["continue", "cancel", "stop", "work-closed"]],
        [reviewed, ["settings-needed", "stop", "work-closed"]],
        [settings, ["settings", "stop", "work-closed"]],
        [submitted, ["settings-invalid", "preview", "stop", "work-closed"]],
        [preview, ["create", "revise", "stop", "work-closed"]],
        [revised, ["settings-revision", "stop", "work-closed"]],
        [created, ["settings-accepted", "stop", "work-closed"]],
        [[...submitted, "settings-invalid"], ["settings", "stop", "work-closed"]],
        [working, ["progress", "stop", "work-closed"]],
        [[...review, "cancel"], ["review", "settings-needed", "settings-invalid", "preview", "settings-revision", "settings-accepted", "progress", "stop", "work-closed"]],
        [[...start, "work-closed"], ["stop", "outcome"]],
        [[...start, "work-closed", "outcome"], []]
    ]) {
        for (const type of known) {
            const session = conversation();
            for (const earlier of prefix) { accept(session, earlier); }
            if (allowed.includes(type)) { assert.doesNotThrow(() => accept(session, type), `${prefix}: ${type}`); }
            else { assert.throws(() => accept(session, type), /out of order/u, `${prefix}: ${type}`); }
        }
    }
});

test("only active conversations expose Stop, including review and correction", () => {
    const session = conversation();
    assert.equal(session.canStop, false);
    accept(session, "hello");
    assert.equal(session.canStop, false);
    for (const type of ["start", "review", "continue", "settings-needed", "settings", "settings-invalid", "settings", "preview", "create", "settings-accepted"]) {
        accept(session, type);
        assert.equal(session.canStop, true);
    }
    accept(session, "stop");
    assert.equal(session.canStop, false);
    accept(session, "work-closed");
    accept(session, "outcome");
    assert.equal(session.canStop, false);
});

test("delayed prompts and acceptance do not change a stopped conversation", () => {
    const session = conversation();
    for (const type of ["hello", "start", "stop", "review", "settings-needed", "settings-invalid", "settings-accepted", "preview", "progress"]) {
        accept(session, type);
    }
    assert.equal(session.stopping, true);
    accept(session, "work-closed");
    accept(session, "outcome");
    assert.equal(session.eof(), true);
});

test("only the latest eligible preview can authorize Create", () => {
    const session = conversation();
    for (const type of ["hello", "start", "settings-needed", "settings"]) { accept(session, type); }
    assert.throws(() => accept(session, "settings-accepted"), /out of order/u);
    session.accept({ type: "preview", previewId: 1, issues: [{ code: "occupied" }] });
    assert.throws(() => session.accept({ type: "create", previewId: 1 }), /out of order/u);
    accept(session, "revise");
    accept(session, "settings-revision");
    accept(session, "settings");
    assert.throws(() => accept(session, "preview"), /out of order/u);
    session.accept({ type: "preview", previewId: 2, issues: [] });
    assert.throws(() => accept(session, "create"), /out of order/u);
    session.accept({ type: "create", previewId: 2 });
    accept(session, "settings-accepted");
});

test("stale Change Destination and repeated Stop cannot change the active decision", () => {
    const session = conversation();
    for (const type of ["hello", "start", "settings-needed", "settings", "preview"]) { accept(session, type); }
    assert.throws(() => session.accept({ type: "revise", previewId: 2 }), /out of order/u);
    accept(session, "stop");
    accept(session, "stop");
    // The preview already displayed before Stop. A repeated delivery and a
    // queued revision notice both leave the stopped session alone.
    accept(session, "preview");
    accept(session, "settings-revision");
    assert.equal(session.stopping, true);
    assert.equal(session.canStop, false);
    accept(session, "work-closed");
    accept(session, "outcome");
    assert.equal(session.eof(), true);
});

test("late Stop preserves the reporting state without reopening work", () => {
    const session = conversation();
    for (const type of ["hello", "start", "work-closed"]) { accept(session, type); }
    assert.equal(session.workClosed, true);
    assert.equal(session.canStop, false);
    accept(session, "stop");
    assert.equal(session.workClosed, true);
    assert.equal(session.canStop, false);
    assert.equal(session.eof(), true);
    accept(session, "outcome");
    assert.equal(session.workClosed, true);
    assert.equal(session.eof(), true);
});
