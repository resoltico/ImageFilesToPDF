"use strict";
const { APP_NAME } = require("../../core/product.js");
const { noImagesHeadline, describeNoImages, workspaceText } = require("../../core/run-report.js");
const { describeOmissions } = require("../../core/selection-policy.js");
const { showCompletion } = require("./completion.js");
const { showDetails } = require("./details-dialog.js");

function reportNoImages(app, result) {
    const { rejected, diagnostics } = result;
    const detail = [describeNoImages(rejected, false), describeOmissions(result), workspaceText(diagnostics)].filter(Boolean).join("\n\n");
    const summary = noImagesHeadline(rejected);
    showDetails(app, { title: APP_NAME, summary, detail, fallbackDetail: `${summary}\n\n${detail}`, buttons: ["OK"] });
    return undefined;
}

function reportResult(app, result) {
    showCompletion(app, result);
    return undefined;
}
module.exports = { reportNoImages, reportResult };
