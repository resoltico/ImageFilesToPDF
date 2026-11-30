"use strict";
const { createProgress: createApplicationProgress } = require("../../../src/application/progress.js");
const { progressText } = require("../../../src/core/progress.js");

function createProgress(sinks, stop) {
    return createApplicationProgress(sinks.map((sink) => ({
        ...sink,
        report(event) {
            const { wording, detailText } = progressText(event);
            sink.report(event.done, wording, detailText);
        }
    })), stop);
}
module.exports = { createProgress };
