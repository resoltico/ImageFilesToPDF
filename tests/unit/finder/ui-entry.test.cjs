"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");
const { createFakeObjC } = require("../ports/fake-objc.cjs");
const { allowWindows } = require("../../../src/finder/quick-action/objc-bridge.js");

function withUI(options, exercise) {
    const entry = require.resolve("../../../src/finder/ui-entry.js");
    const startup = require.resolve("../../../src/finder/ui-startup.js");
    const workflow = require.resolve("../../../src/finder/quick-action/main.js");
    const ids = [startup, workflow, entry];
    const previous = ids.map((id) => require.cache[id]);
    const globals = { ObjC: globalThis.ObjC, $: globalThis.$, Application: globalThis.Application, iftpFinderInputs: globalThis.iftpFinderInputs };
    const { ns, objc, state } = createFakeObjC({ policy: 2 });
    const trace = [];
    const dialog = { displayDialog(text, details) { trace.push([text, details]); } };
    ns.NSApplication.sharedApplication.activateIgnoringOtherApps = (force) => trace.push(["activate", force, state.policy]);
    let foundationLoaded = false;
    globalThis.ObjC = { ...objc, import(name) {
        if (name === "Foundation") { foundationLoaded = true; }
        if (name === "AppKit" && options.noAppKit) { throw new Error("nothing found to import"); }
    } };
    globalThis.$ = ns;
    globalThis.Application = { currentApplication: () => dialog };
    globalThis.iftpFinderInputs = options.items;
    require.cache[startup] = { id: startup, filename: startup, loaded: true,
        exports: { acknowledgeStartup: () => {
            assert.equal(foundationLoaded, true, "The handshake needs Foundation, including when AppKit is unavailable.");
            trace.push(["ready", state.policy]);
            if (options.startupError) { throw options.startupError; }
        } } };
    require.cache[workflow] = { id: workflow, filename: workflow, loaded: true,
        exports: { runQuickAction: (items) => {
            trace.push(["workflow", items, state.policy]);
            if (options.workflowError) { throw options.workflowError; }
        } } };
    delete require.cache[entry];
    try { exercise(require("../../../src/finder/ui-entry.js").run, { trace, state, dialog }); }
    finally {
        ids.forEach((id, index) => {
            if (previous[index]) { require.cache[id] = previous[index]; }
            else { delete require.cache[id]; }
        });
        Object.assign(globalThis, globals);
    }
}

test("the worker keeps one window policy through the entire workflow", () => {
    const items = ["/one.png"];
    withUI({ items }, (run, { trace, state }) => {
        assert.equal(run(), undefined);
        assert.deepEqual(trace, [["activate", true, 1], ["ready", 1], ["workflow", items, 1]]);
        assert.deepEqual(state.policies, [1, 2]);
    });
});

test("invalid inputs do not earn an acknowledgment", () => {
    for (const items of [undefined, "/one.png", [42]]) {
        withUI({ items }, (run, { trace, state }) => {
            assert.throws(run, /invalid selection/u);
            assert.deepEqual(trace, []);
            assert.deepEqual(state.policies, []);
        });
    }
});

test("the worker restores the policy if the startup channel fails", () => {
    const startupError = new Error("closed");
    withUI({ items: [], startupError }, (run, { trace, state }) => {
        assert.throws(run, (error) => error === startupError);
        assert.deepEqual(trace, [["activate", true, 1], ["ready", 1]]);
        assert.deepEqual(state.policies, [1, 2]);
    });
});

test("a fault after acknowledgment is visible with Standard Additions", () => {
    withUI({ items: [], noAppKit: true, workflowError: new Error("unexpected failure") }, (run, { trace, dialog, state }) => {
        run();
        assert.deepEqual(trace.slice(0, 2), [["ready", 2], ["workflow", [], 2]]);
        assert.match(trace[2][0], /could not complete its work.*unexpected failure/su);
        assert.deepEqual(trace[2][1], { withTitle: "Image Files to PDF", buttons: ["OK"] });
        assert.equal(dialog.includeStandardAdditions, true);
        assert.deepEqual(state.policies, []);
    });
});

test("window policy is left alone if already viable and refusal is visible", () => {
    const viable = createFakeObjC({ policy: 1 });
    allowWindows(viable.ns)();
    assert.deepEqual(viable.state.policies, []);
    const refused = createFakeObjC({ policy: 2 });
    refused.ns.NSApplication.sharedApplication.setActivationPolicy = () => false;
    assert.throws(() => allowWindows(refused.ns), /would not let the Finder interface open windows/u);
});
