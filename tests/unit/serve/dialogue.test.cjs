"use strict";
const { setImmediate } = require("node:timers");
const test = require("node:test");
const assert = require("node:assert/strict");
const loaded = {};
test.before(() => { Object.assign(loaded, require("../../../src/serve/dialogue.js")); });
const { interactions } = require("../../../src/serve/interactions.js");
const { UserCanceled } = require("../../../src/core/errors.js");
const { conversation } = require("../../../src/finder-wire/session.js");

function started() {
    const state = conversation();
    state.accept({ type: "hello" });
    state.accept({ type: "start" });
    return state;
}

function settled(promise) {
    const nextTurn = new Promise((resolve, reject) => {
        setImmediate(() => reject(new Error("The dialogue did not settle its pending answer.")));
    });
    return Promise.race([promise, nextTurn]);
}

test("the message dialogue admits exactly one matching answer and latches Stop", async () => {
    let stopped = false;
    const queue = loaded.dialogue({
        checkpoint() { if (stopped) { throw new UserCanceled(); } },
        requestStop() { stopped = true; }
    }, started());
    assert.throws(() => queue.expect({ type: "phase" }), /out of order/u);
    assert.throws(() => queue.receive({ type: "continue" }), /out of order/u);
    const review = queue.expect({ type: "review" });
    assert.throws(() => queue.expect({ type: "settings-needed" }), /out of order/u);
    assert.throws(() => queue.receive({ type: "settings" }), /out of order/u);
    const continuation = { type: "continue" };
    queue.receive(continuation);
    assert.equal(await settled(review), continuation);
    const settings = queue.expect({ type: "settings-needed" });
    queue.stop();
    await assert.rejects(settled(settings), UserCanceled);
    queue.stop();
    assert.throws(() => queue.expect({ type: "settings-invalid" }), UserCanceled);
});

test("the interaction translates structured progress and sends only review and settings requests", async () => {
    const events = [];
    const answers = [{ type: "continue" }, { type: "settings", values: { mode: "separate" } },
        { type: "settings", values: { mode: "combined" } }, { type: "settings", values: { mode: "separate" } }];
    const session = interactions((event) => events.push(event), (event) => { events.push(event); return answers.shift(); });
    const progress = { phase: "progressCheckingImages", done: 1, images: 2, detail: { done: 1, total: 2 } };
    session.sink.start(3);
    session.sink.report(progress);
    session.sink.pause();
    session.sink.close();
    assert.equal(await session.review({ count: 2 }), true);
    assert.deepEqual((await session.settings({ count: 2 })).values, { mode: "separate" });
    assert.deepEqual((await session.settings(null, [{ code: "choice" }])).values, { mode: "combined" });
    assert.deepEqual((await session.settings(null, undefined, true)).values, { mode: "separate" });
    assert.deepEqual(events, [{ type: "progress", ...progress, total: 3 }, { type: "review", context: { count: 2 } },
        { type: "settings-needed", context: { count: 2 } }, { type: "settings-invalid", issues: [{ code: "choice" }] },
        { type: "settings-revision" }]);
});

test("a stop that rejects an unawaited question leaves no unhandled rejection", async () => {
    const unhandled = [];
    const listener = (reason) => unhandled.push(reason);
    process.on("unhandledRejection", listener);
    try {
        const exchange = loaded.dialogue({ checkpoint: () => undefined, requestStop: () => undefined }, started());
        exchange.expect({ type: "review" });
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

test("Finder preview requires a separate Create reply and supports editing", async () => {
    const plan = { documents: [{ target: { kind: "automatic", path: "/out/sample.pdf" }, embeddedSourceMetadata: 0 }] };
    const decisions = [{ type: "revise", previewId: 1 }, { type: "create", previewId: 2 }];
    const diagnostics = [{ code: "provisional-output-occupied", stage: "planning", params: { path: "/out/sample.pdf" }, message: "Occupied." }];
    const session = interactions(() => undefined, (event) => {
        assert.deepEqual(event, { type: "preview", previewId: 3 - decisions.length, plan, issues: [], ...(decisions.length === 2 ? {} : { diagnostics }) });
        return decisions.shift();
    });
    assert.equal(await session.preview(plan, []), false);
    assert.equal(await session.preview(plan, [], diagnostics), true);
});

test("a Stop after work closed does not stop receipt delivery", () => {
    const state = started();
    state.accept({ type: "work-closed" });
    const commands = { requestStop() { assert.fail("reporting must continue"); } };
    loaded.dialogue(commands, state).stop();
    assert.equal(state.workClosed, true);
    assert.doesNotThrow(() => state.accept({ type: "outcome" }));
});

test("a protocol refusal stops executable work and rejects the pending question with the original fault", async () => {
    const cause = new Error("An invalid message was received.");
    const failure = new loaded.ClientProtocolError(cause);
    const [issue] = failure.issues;
    assert.equal(failure.cause, cause);
    assert.deepEqual([issue.code, issue.stage, issue.message, issue.diagnostic.message], [
        "protocol", "transport", "The Finder session ended because it received an invalid message.", cause.message
    ]);
    const state = started();
    let stops = 0;
    const queue = loaded.dialogue({ checkpoint: () => undefined, requestStop() { stops += 1; } }, state);
    const answer = queue.expect({ type: "review" });
    queue.abort(failure);
    await assert.rejects(settled(answer), (error) => error === failure);
    queue.abort(failure);
    state.accept({ type: "work-closed" });
    queue.abort(failure);
    assert.equal(stops, 2);
    assert.doesNotThrow(() => state.accept({ type: "outcome" }));
});
