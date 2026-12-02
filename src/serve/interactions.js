"use strict";
const { UserCanceled } = require("../core/errors.js");

function progressSink(send) {
    let total = 0;
    return {
        start(value) { total = value; },
        report(event) {
            send({ type: "progress", ...event, total });
        },
        pause() {
            // Review and settings events tell the client to pause.
        },
        close() {
            // The final receipt closes the client display.
        }
    };
}

function interactions(send, ask) {
    return {
        sink: progressSink(send),
        async review(context) { return (await ask({ type: "review", context })).type === "continue"; },
        acceptSettings(values) { send({ type: "settings-accepted", values }); },
        async preview(plan, issues, diagnostics = []) {
            return (await ask({ type: "preview", plan, issues, ...(diagnostics.length ? { diagnostics } : {}) })).type === "create";
        },
        async settings(context, issues) {
            const answer = await ask(issues ? { type: "settings-invalid", issues } : { type: "settings-needed", context });
            if (answer.type !== "settings") { throw new UserCanceled(); }
            return answer;
        }
    };
}
module.exports = { interactions };
