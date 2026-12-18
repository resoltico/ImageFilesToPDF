"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");
const { openPanel } = require("../../../src/finder/quick-action/panel.js");
const { createFakeObjC } = require("../ports/fake-objc.cjs");

const POLICY_PROHIBITED = 2;

test("a bridge that cannot be had is no panel", () => {
    assert.equal(openPanel(null), null);
});

test("a host that refuses an object is no panel, and no policy left changed", () => {
    const { ns, objc, state } = createFakeObjC({ policy: POLICY_PROHIBITED });

    ns.NSPanel = {
        alloc: {
            get initWithContentRectStyleMaskBackingDefer() {
                throw new Error("no window server here");
            }
        }
    };

    assert.throws(() => openPanel({ objc, ns }), /no window server/u);
    assert.deepEqual(state.policies, []);
});

test("a host that can be reached is a panel, and may show a window", () => {
    const { ns, objc, state } = createFakeObjC({ policy: POLICY_PROHIBITED });
    const sink = openPanel({ objc, ns }, () => 0);

    assert.deepEqual(
        Object.keys(sink).sort(),
        ["close", "pause", "poll", "report", "start"]
    );
    sink.close();
    assert.deepEqual(state.policies, [], "the UI entry owns activation for every window");
});
