"use strict";
const { PDF_MODE } = require("./settings.js");

const { basename } = require("./paths.js");
const { plural } = require("./formatting.js");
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
function selectionSummary({ count = 0, selectedFolders = 0 } = {}) {
    if (count === 0) {
        return "Choose how to save your images as PDF files.";
    }

    return selectedFolders > 0
        ? `Found ${plural(count, "image")} in your selection, including subfolders.`
        : `You have selected ${plural(count, "image")}.`;
}

function outputSummary(mode, context) {
    const { documents, pages } = context.previews[mode];
    return mode === PDF_MODE.combined
        ? `${plural(documents, "PDF")} with ${plural(pages, "page")}`
        : plural(documents, "single-page PDF");
}

// The stepwise mode prompt presents both possible outcomes before a choice.
function outputAlternatives(context) {
    const count = context.count ?? 0;
    if (count === 0) {
        return "Save one PDF with a page for each image, or a single-page PDF per image.";
    }

    if (count === 1) {
        return "Either option creates the same PDF with 1 page, named after the image.";
    }

    return `For this selection: ${outputSummary(PDF_MODE.combined, context)}, or ` +
        `${outputSummary(PDF_MODE.separate, context)}.`;
}

const PAGE_LAYOUT_NOTE = "Each image gets its own page, centered without " +
    "cropping. The original files are not changed.";
/*
 * A combined PDF goes to the first image's folder, in path order. Separate
 * PDFs follow their sources: into the folder that was selected when an image
 * was found inside one, beside the image when it was selected itself.
 */
function destinationSummary(context, mode) {
    const folders = context.previews?.[mode].folders ?? [];
    if (folders.length === 0) {
        return "";
    }

    if (folders.length === 1) {
        return `Save to: ${displayPath(folders[0])}`;
    }

    return "Separate PDFs save in each folder you selected, or " +
        `beside each image you selected: ${plural(folders.length, "folder")}.`;
}

function formSummary(context, mode) {
    const { count = 0 } = context;
    if (count === 0) { return "Choose the PDF settings."; }
    const { folders } = context.previews[mode];
    let destination = "the source folder";
    if (folders.length > 1) { destination = plural(folders.length, "folder"); }
    else if (folders.length > 0) { const name = basename(folders[0]); destination = name ? displayPath(`${name}/`) : "/"; }
    return `${plural(count, "image")} → ${outputSummary(mode, context)}, saved in ${destination}`;
}

module.exports = {
    formSummary,
    selectionSummary,
    outputSummary,
    outputAlternatives,
    destinationSummary,
    PAGE_LAYOUT_NOTE
};
