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
    let previewId = 0;
    return {
        sink: progressSink(send),
        async review(context) { return (await ask({ type: "review", context })).type === "continue"; },
        acceptSettings(values) { send({ type: "settings-accepted", values }); },
        async preview(plan, issues, diagnostics = []) {
            previewId += 1;
            return (await ask({ type: "preview", previewId, plan, issues, ...(diagnostics.length ? { diagnostics } : {}) })).type === "create";
        },
        async settings(context, issues, revision) {
            const prompt = issues ? { type: "settings-invalid", issues } : { type: "settings-needed", context };
            const event = revision ? { type: "settings-revision" } : prompt;
            const answer = await ask(event);
            if (answer.type !== "settings") { throw new UserCanceled(); }
            return answer;
        }
    };
}
module.exports = { interactions };
