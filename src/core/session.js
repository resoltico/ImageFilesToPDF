"use strict";
const { message } = require("./messages.js");

const ACTIVE = { stop: "stopping", outcome: "terminal" };
const NEXT = {
    opening: { hello: "ready" },
    ready: { start: "running" },
    running: { ...ACTIVE, review: "review", "settings-needed": "asking", progress: "running" },
    review: { ...ACTIVE, continue: "reviewed", cancel: "stopping" },
    reviewed: { ...ACTIVE, "settings-needed": "asking" },
    asking: { ...ACTIVE, settings: "submitted" },
    submitted: { ...ACTIVE, "settings-invalid": "asking", "settings-accepted": "working" },
    working: { ...ACTIVE, progress: "working" },
    stopping: { ...ACTIVE, review: "stopping", "settings-needed": "stopping",
        "settings-invalid": "stopping", "settings-accepted": "stopping", progress: "stopping" },
    terminal: {}
};

function conversation() {
    let state = "opening";
    return {
        get stopping() { return state === "stopping"; },
        get canStop() { return state !== "stopping" && Object.hasOwn(NEXT[state], "stop"); },
        eof() {
            if (state === "terminal") { return true; }
            state = "stopping";
            return false;
        },
        accept(type) {
            const transitions = NEXT[state];
            if (!Object.hasOwn(transitions, type)) { throw new Error(message("engineMessageOrder")); }
            state = transitions[type];
        }
    };
}
module.exports = { conversation };
