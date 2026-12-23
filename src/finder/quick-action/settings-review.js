"use strict";
const { ACTIONS, message: wording, renderDiagnostic } = require("../../core/messages.js");

const { PDF_MODE } = require("../../core/settings.js");
const { APP_NAME } = require("../../core/product.js");
const { UserCanceled } = require("../../core/errors.js");
const { CREATE_BUTTON, CANCEL_BUTTON } = require("./settings-model.js");
const { PAPER_SIZE, labelOfValue } = require("./settings-model.js");
const { destinationSummary, pageMarginSummary } = require("../../core/output-description.js");
const { basename, dirname } = require("../../core/paths.js");
const { displayPath } = require("../../core/display-path.js");

/*
 * The two questions an interactive run asks besides its settings.
 *
 * Both are consent, so both answer only with the button that goes on: the
 * Cancel button is the dialog's cancel button, and anything else that comes
 * back is taken as a cancellation rather than as agreement. A command-line run
 * never reaches either -- its configuration is the whole of what it is told.
 */

const REVIEW_SUMMARY = wording("finderReviewSettings");

// A summary that carries a fact leads the text where there is no native alert
// to show it; the settings review's summary only names the step, so it does not.
function confirmAction(app, message, button, summary = REVIEW_SUMMARY) {
    const { showDetails } = require("./details-dialog.js");
    const fallbackDetail = summary === REVIEW_SUMMARY ? message : `${summary}\n\n${message}`;
    const answer = showDetails(app, { title: APP_NAME,
        summary, detail: message, fallbackDetail,
        buttons: [button, CANCEL_BUTTON] });
    if (answer !== 0) { throw new UserCanceled(); }
}

/*
 * Items that will not be converted are shown before the settings rather than
 * only after the run, so leaving out a locked folder is something agreed to
 * instead of something discovered afterwards.
 */
// The name leads so the reason reads beside it; a deep path follows on its own line.
function refusalLines(entry, locale) {
    const reason = renderDiagnostic(entry, displayPath, locale);
    if (!entry.path) { return `${displayPath(entry.name)}: ${reason}`; }
    const path = entry.path.replace(/(?<=.)\/+$/u, "");
    return `${displayPath(basename(path))}: ${reason}\nin ${displayPath(dirname(path))}`;
}

function reviewSelection(app, context) {
    const { rejected } = context;

    if (rejected.length > 0) {
        const question = wording("selectionContinue", { count: context.count }, undefined, context.locale);
        const explanation = wording("selectionExcluded", { count: rejected.length }, undefined, context.locale);
        const detail = [explanation, ...rejected.map((entry) => refusalLines(entry, context.locale))].join("\n\n");
        confirmAction(app, detail, ACTIONS.continue, question);
    }
}

/*
 * The form ends with its Create button; the stepwise dialogs end with the
 * last answer, which is not consent to write anything. So they finish on the
 * same question the form asks, stated with the answers actually given.
 */
function confirmSettings(app, settings, context) {
    const modeMessage = settings.mode === PDF_MODE.combined ? "confirmCombined" : "confirmSeparate";
    const id = context.count > 0 ? modeMessage : "confirmNoPreview";
    const output = wording(id, { count: context.count }, undefined, context.locale);

    confirmAction(app, [
        output,
        wording("pageLayoutNote", {}, undefined, context.locale),
        pageMarginSummary(settings, context.locale),
        wording("settingsReviewNumbers", { paper: labelOfValue(PAPER_SIZE, settings.paperSize),
            orientation: settings.orientation, resolutionLimit: settings.resolutionLimit, quality: settings.quality }, undefined, context.locale),
        wording("finderBackgroundValue", { background: settings.background }),
        destinationSummary(context, settings.mode, context.locale)
    ].filter(Boolean).join("\n"), CREATE_BUTTON);

    return settings;
}

module.exports = { reviewSelection, confirmSettings };
