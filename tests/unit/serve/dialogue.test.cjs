"use strict";
const { setImmediate } = require("node:timers");
const test = require("node:test");
const assert = require("node:assert/strict");
const { dialogue } = require("../../../src/serve/dialogue.js");
const { interactions } = require("../../../src/serve/interactions.js");
const { UserCanceled } = require("../../../src/core/errors.js");
const { conversation } = require("../../../src/core/session.js");

function started() {
    const state = conversation();
    state.accept("hello");
    state.accept("start");
    return state;
}

test("the message dialogue admits exactly one matching answer and latches Stop", async () => {
    let stopped = false;
    const queue = dialogue({
        checkpoint() { if (stopped) { throw new UserCanceled(); } },
        requestStop() { stopped = true; }
    }, started());
    assert.throws(() => queue.expect("phase"), /out of order/u);
    assert.throws(() => queue.receive({ type: "continue" }), /out of order/u);
    const review = queue.expect("review");
    assert.throws(() => queue.expect("settings-needed"), /out of order/u);
    assert.throws(() => queue.receive({ type: "settings" }), /out of order/u);
    const continuation = { type: "continue" };
    queue.receive(continuation);
    assert.equal(await review, continuation);
    const settings = queue.expect("settings-needed");
    queue.stop();
    await assert.rejects(settings, UserCanceled);
    queue.stop();
    assert.throws(() => queue.expect("settings-invalid"), UserCanceled);
});

test("the interaction translates structured progress and sends only review and settings requests", async () => {
    const events = [];
    const answers = [{ type: "continue" }, { type: "settings", values: { mode: "separate" } },
        { type: "settings", values: { mode: "combined" } }];
    const session = interactions((event) => events.push(event), (event) => { events.push(event); return answers.shift(); });
    const progress = { phase: "progressCheckingImages", done: 1, images: 2, detail: { done: 1, total: 2 } };
    session.sink.start(3);
    session.sink.report(progress);
    session.sink.pause();
    session.sink.close();
    assert.equal(await session.review({ count: 2 }), true);
    assert.deepEqual(await session.settings({ count: 2 }), { mode: "separate" });
    assert.deepEqual(await session.settings(null, [{ code: "choice" }]), { mode: "combined" });
    assert.deepEqual(events, [{ type: "progress", ...progress, total: 3 }, { type: "review", context: { count: 2 } },
        { type: "settings-needed", context: { count: 2 } }, { type: "settings-invalid", issues: [{ code: "choice" }] }]);
});

test("a stop that rejects an unawaited question leaves no unhandled rejection", async () => {
    const unhandled = [];
    const listener = (reason) => unhandled.push(reason);
    process.on("unhandledRejection", listener);
    try {
        const exchange = dialogue({ checkpoint: () => undefined, requestStop: () => undefined }, started());
        exchange.expect("review");
        exchange.stop();
        await new Promise((resolve) => { setImmediate(resolve); });
        await new Promise((resolve) => { setImmediate(resolve); });
    } finally { process.off("unhandledRejection", listener); }
    assert.deepEqual(unhandled, []);
});

test("settings requires the reply the conversation promised", async () => {
    const session = interactions(() => undefined, () => ({ type: "stop" }));
    await assert.rejects(() => session.settings({}), UserCanceled);
});
