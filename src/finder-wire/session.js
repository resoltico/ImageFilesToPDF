"use strict";
const { message } = require("../core/messages.js");

const ACTIVE = { stop: "stopping", outcome: "terminal" };
const NEXT = {
    opening: { hello: "ready" },
    ready: { start: "running" },
    running: { ...ACTIVE, review: "review", "settings-needed": "asking", progress: "running" },
    review: { ...ACTIVE, continue: "reviewed", cancel: "stopping" },
    reviewed: { ...ACTIVE, "settings-needed": "asking" },
    asking: { ...ACTIVE, settings: "submitted" },
    submitted: { ...ACTIVE, "settings-invalid": "asking", preview: "preview" },
    preview: { ...ACTIVE, create: "created", revise: "revising" },
    revising: { ...ACTIVE, "settings-revision": "asking" },
    created: { ...ACTIVE, "settings-accepted": "working" },
    working: { ...ACTIVE, progress: "working" },
    stopping: { ...ACTIVE, review: "stopping", "settings-needed": "stopping",
        "settings-invalid": "stopping", "settings-revision": "stopping", "settings-accepted": "stopping",
        preview: "stopping", progress: "stopping" },
    terminal: {}
};

function conversation() {
    let state = "opening";
    let preview = { id: 0 };
    return {
        get stopping() { return state === "stopping"; },
        get canStop() { return state !== "stopping" && Object.hasOwn(NEXT[state], "stop"); },
        eof() {
            if (state === "terminal") { return true; }
            state = "stopping";
            return false;
        },
        accept({ type, previewId: id, issues }) {
            const transitions = NEXT[state];
            if (!Object.hasOwn(transitions, type)) { throw new Error(message("engineMessageOrder")); }
            if (type === "preview" && state === "submitted") {
                if (id !== preview.id + 1) { throw new Error(message("engineMessageOrder")); }
                preview = { id, canCreate: issues.length === 0 };
            }
            if ((type === "create" || type === "revise") && (id !== preview.id || (type === "create" && !preview.canCreate))) {
                throw new Error(message("engineMessageOrder"));
            }
            state = transitions[type];
        }
    };
}
module.exports = { conversation };
