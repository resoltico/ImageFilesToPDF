"use strict";
const { APP_NAME } = require("../../core/product.js");
const { noImagesHeadline, describeNoImages, workspaceText } = require("../../core/run-report.js");
const { showCompletion } = require("./completion.js");
const { showDetails } = require("./details-dialog.js");

function reportNoImages(app, rejected, diagnostics) {
    const workspaces = workspaceText(diagnostics);
    const explanation = describeNoImages(rejected, false);
    const detail = workspaces ? `${explanation}\n\n${workspaces}` : explanation;
    const summary = noImagesHeadline(rejected);
    showDetails(app, { title: APP_NAME, summary, detail, fallbackDetail: `${summary}\n\n${detail}`, buttons: ["OK"] });
    return undefined;
}

function reportResult(app, result) {
    showCompletion(app, result);
    return undefined;
}
module.exports = { reportNoImages, reportResult };
