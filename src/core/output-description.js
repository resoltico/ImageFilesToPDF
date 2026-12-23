"use strict";
const { PDF_MODE, SETTINGS_SCHEMA } = require("./settings.js");

const { basename } = require("./paths.js");
const { DEFAULT_LOCALE, message } = require("./messages.js");
const { displayPath } = require("./display-path.js");

/*
 * What will be created, said before anything is.
 *
 * Every sentence here describes the output in pages as well as files, because
 * "one PDF with all images" was read as a collage: the mode groups pages into
 * files and never changes how an image sits on its page.
 */

/*
 * Input facts carried from admission, never inferred from a path's spelling:
 * whether folders were selected decides whether the images were chosen or
 * found, and the folders the images belong to decide where PDFs go.
 */

/*
 * Candidates for conversion, not a promise: an image counted here can still
 * turn out to be damaged.
 */
function selectionSummary({ count = 0, selectedFolders = 0 } = {}, locale = DEFAULT_LOCALE) {
    if (count === 0) {
        return message("selectionChoose", {}, undefined, locale);
    }

    return message(selectedFolders > 0 ? "selectionFound" : "selectionPicked", { count }, undefined, locale);
}

// The stepwise mode prompt presents both possible outcomes before a choice.
function outputAlternatives(context, locale = DEFAULT_LOCALE) {
    const count = context.count ?? 0;
    if (count === 0) {
        return message("modeAlternativesUnknown", {}, undefined, locale);
    }

    if (count === 1) {
        return message("modeAlternativesSingle", {}, undefined, locale);
    }

    return message("modeAlternatives", { count }, undefined, locale);
}

/*
 * A combined PDF goes to the first image's folder, in path order. Separate
 * PDFs follow their sources: into the folder that was selected when an image
 * was found inside one, beside the image when it was selected itself.
 */
function destinationSummary(context, mode, locale = DEFAULT_LOCALE) {
    const folders = context.previews?.[mode].folders ?? [];
    if (folders.length === 0) {
        return "";
    }

    if (folders.length === 1) {
        return message("destinationPreviewPath", { path: folders[0] }, undefined, locale);
    }

    return message("destinationPreviewFolders", { count: folders.length }, undefined, locale);
}

function formSummary(context, mode, locale = DEFAULT_LOCALE) {
    const { count = 0 } = context;
    if (count === 0) { return message("formSettings", {}, undefined, locale); }
    const { folders } = context.previews[mode];
    if (folders.length > 1) { return message("formSeparateFolders", { count, folders: folders.length }, undefined, locale); }
    const name = basename(folders[0] ?? "");
    const location = name ? displayPath(`${name}/`) : (folders[0] ?? message("formSourceFolder", {}, undefined, locale));
    return message(mode === PDF_MODE.combined ? "formCombined" : "formSeparate", { count, location }, undefined, locale);
}

function pageMarginSummary(settings, locale) {
    const { label } = SETTINGS_SCHEMA.marginPercent.choices.find(({ value }) => value === settings.marginPercent);
    return message("settingMarginSummary", { margin: label }, undefined, locale);
}

module.exports = {
    formSummary,
    pageMarginSummary,
    selectionSummary,
    outputAlternatives,
    destinationSummary
};
