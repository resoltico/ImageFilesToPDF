"use strict";
const { message } = require("./messages.js");

const REQUESTS = new Map([
    ["review", { from: ["running"], answers: new Map([["continue", "reviewed"], ["cancel", "stopping"]]) }],
    ["settings-needed", { from: ["running", "reviewed"], answers: new Map([["settings", "submitted"]]) }],
    ["settings-invalid", { from: ["submitted"], answers: new Map([["settings", "submitted"]]) }]
]);

function conversation() {
    let state = "opening";
    let pending = null;
    function invalid() { throw new Error(message("engineMessageOrder")); }
    function request(type) {
        if (state === "stopping") { return; }
        const next = REQUESTS.get(type);
        if (pending || !next.from.includes(state)) { invalid(); }
        pending = next;
    }
    function answer(type) {
        if (state === "stopping" || !pending?.answers.has(type)) { invalid(); }
        state = pending.answers.get(type);
        pending = null;
    }
    return {
        get stopping() { return state === "stopping"; },
        eof() {
            if (state === "terminal") { return true; }
            state = "stopping";
            return false;
        },
        accept(type) {
            if (state === "terminal") { invalid(); }
            if (type === "hello" && state === "opening") { state = "ready"; return; }
            if (type === "start" && state === "ready") { state = "running"; return; }
            if (state === "opening" || state === "ready") { invalid(); }
            if (type === "outcome") { state = "terminal"; return; }
            if (type === "stop") { state = "stopping"; return; }
            if (type === "progress") {
                if (state !== "stopping" && (pending || state === "reviewed")) { invalid(); }
                if (state === "submitted") { state = "working"; }
                return;
            }
            if (REQUESTS.has(type)) { request(type); }
            else { answer(type); }
        }
    };
}
module.exports = { conversation };
