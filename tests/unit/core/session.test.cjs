"use strict";
const assert = require("node:assert/strict");
const test = require("node:test");
const { conversation } = require("../../../src/core/session.js");

test("the conversation requires start, allows a retry before work, and settles once", () => {
    const session = conversation();
    assert.throws(() => session.accept("start"), /out of order/u);
    session.accept("hello");
    assert.throws(() => session.accept("progress"), /out of order/u);
    for (const type of ["start", "review", "continue", "settings-needed", "settings", "settings-invalid", "settings", "settings-accepted", "progress"]) {
        session.accept(type);
    }
    assert.throws(() => session.accept("settings-invalid"), /out of order/u);
    session.accept("outcome");
    assert.equal(session.eof(), true);
    assert.throws(() => session.accept("outcome"), /out of order/u);
});

test("progress cannot replace a pending review, and Stop suppresses its late reply", () => {
    const session = conversation();
    for (const type of ["hello", "start", "review"]) { session.accept(type); }
    assert.throws(() => session.accept("progress"), /out of order/u);
    assert.equal(session.eof(), false);
    assert.equal(session.stopping, true);
    assert.throws(() => session.accept("continue"), /out of order/u);
    session.accept("outcome");
});

test("each conversation state rejects messages from other phases", () => {
    const hello = ["hello"];
    const start = [...hello, "start"];
    const review = [...start, "review"];
    const reviewed = [...review, "continue"];
    const settings = [...reviewed, "settings-needed"];
    const submitted = [...settings, "settings"];
    const working = [...submitted, "settings-accepted", "progress"];
    const known = ["hello", "start", "review", "continue", "cancel", "settings-needed",
        "settings", "settings-invalid", "settings-accepted", "progress", "stop", "outcome", "", "constructor"];
    for (const [prefix, allowed] of [
        [[], ["hello"]],
        [hello, ["start"]],
        [start, ["review", "settings-needed", "progress", "stop", "outcome"]],
        [review, ["continue", "cancel", "stop", "outcome"]],
        [reviewed, ["settings-needed", "stop", "outcome"]],
        [settings, ["settings", "stop", "outcome"]],
        [submitted, ["settings-invalid", "settings-accepted", "stop", "outcome"]],
        [[...submitted, "settings-invalid"], ["settings", "stop", "outcome"]],
        [working, ["progress", "stop", "outcome"]],
        [[...review, "cancel"], ["review", "settings-needed", "settings-invalid", "settings-accepted", "progress", "stop", "outcome"]],
        [[...start, "outcome"], []]
    ]) {
        for (const type of known) {
            const session = conversation();
            for (const earlier of prefix) { session.accept(earlier); }
            if (allowed.includes(type)) { assert.doesNotThrow(() => session.accept(type), `${prefix}: ${type}`); }
            else { assert.throws(() => session.accept(type), /out of order/u, `${prefix}: ${type}`); }
        }
    }
});

test("only active conversations expose Stop, including review and correction", () => {
    const session = conversation();
    assert.equal(session.canStop, false);
    session.accept("hello");
    assert.equal(session.canStop, false);
    for (const event of ["start", "review", "continue", "settings-needed", "settings", "settings-invalid", "settings", "settings-accepted"]) {
        session.accept(event);
        assert.equal(session.canStop, true);
    }
    session.accept("stop");
    assert.equal(session.canStop, false);
    session.accept("outcome");
    assert.equal(session.canStop, false);
});

test("delayed prompts and acceptance do not change a stopped conversation", () => {
    const session = conversation();
    for (const type of ["hello", "start", "stop", "review", "settings-needed", "settings-invalid", "settings-accepted", "preview", "progress"]) {
        session.accept(type);
    }
    assert.equal(session.stopping, true);
    session.accept("outcome");
    assert.equal(session.eof(), true);
});
