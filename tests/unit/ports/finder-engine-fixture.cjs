"use strict";

const assert = require("node:assert/strict");
const { createFoundation, withFoundation } = require("./fake-foundation.cjs");
const { engineSession } = require("../../../src/finder/quick-action/engine-client.js");
const { MINIMUM_NODE_VERSION } = require("../../../src/core/product.js");

const BIN = "/opt/x/bin";
const NODE = `${BIN}/node`;

/*
 * A child whose output is a queue: the engine's opening lines, then whatever
 * `answer` queues in reply to each line the client sends. It has exited once
 * the queue is empty.
 */
function scriptedChild({ output = [], answer = () => [], status = 0, diagnostic = "", inputBroken = false } = {}) {
    const queue = [...output];
    let polls = 0;
    const child = {
        sent: [], inputFinished: false, closedCount: 0,
        send(text) { const event = JSON.parse(text); child.sent.push(event); queue.push(...answer(event)); },
        finishInput() { child.inputFinished = true; },
        closed() {
            polls += 1;
            assert.ok(polls <= 100, "The synthetic engine kept polling after the scripted exchange.");
            return queue.length === 0;
        },
        tick() {
            assert.ok(queue.length, "The synthetic engine has no further frame.");
            return queue.shift();
        },
        result: () => ({ status, diagnostic }),
        inputBroken: () => inputBroken,
        close() { child.closedCount += 1; }
    };
    return child;
}

function versionChild(output, status = 0) {
    return scriptedChild({ output: [output], status });
}

function launcher(engine, versions = { [NODE]: () => versionChild(`v${MINIMUM_NODE_VERSION}\n`) }) {
    const launched = [];
    const launch = (executable, args) => {
        launched.push({ executable, args });
        return args[0] === "--version" ? versions[executable]() : engine;
    };
    return { launch, launched };
}

function hooks(overrides = {}) {
    const calls = [];
    return {
        calls,
        progress: (event) => calls.push(["progress", event.type]),
        review: (context) => calls.push(["review", context.count]),
        settings: (context, issues) => { calls.push(["settings", issues?.length ?? null]); return { quality: 80 }; },
        acceptSettings: () => undefined,
        stopped: () => false,
        ...overrides
    };
}

function session(engine, hookSet, options = {}) {
    const foundation = createFoundation({ executables: [NODE], home: "/Users/someone" });
    const { launch, launched } = launcher(engine, options.versions);
    const materialized = [];
    const materialize = (bundle, home) => { materialized.push([bundle, home]); return `${home}/engine.cjs`; };
    const run = () => withFoundation(foundation, () => engineSession({ identity: "paired" }, ["/in/a.png"], hookSet,
        { directories: [BIN], launch, materialize, ...options.session }));
    return { run, launched, materialized };
}

module.exports = { BIN, NODE, scriptedChild, versionChild, launcher, hooks, session };
