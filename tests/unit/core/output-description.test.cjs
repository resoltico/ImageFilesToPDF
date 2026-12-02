"use strict";
const { previewContext } = require("../ports/preview-context.cjs");

const {selectionContext}=require("../../../src/core/selection-policy.js");
const assert = require("node:assert/strict");
const test = require("node:test");
const {
    selectionSummary, outputSummary,
    outputAlternatives, destinationSummary
} = require("../../../src/core/output-description.js");

test("selection context preserves provenance and deduplicates ordered destinations", () => {
    assert.deepEqual(selectionContext({ images: [], rejected: [], duplicates: [], skipped: [] }), {
        ...previewContext(0)
    });
    const rejected = [{ path: "/a/bad", reason: "unreadable folder" }];

    assert.deepEqual(selectionContext({
        images: [{ folder: "/a/" }, { folder: "/b/" }, { folder: "/a/" }],
        selectedFolders: 2,
        rejected, duplicates: [], skipped: []
    }), previewContext(3, ["/a/", "/b/"], { selectedFolders: 2, rejected }));
});

test("selection wording distinguishes direct choices, folder discoveries and unknown counts", () => {
    assert.equal(selectionSummary(), "Choose how to save your images as PDF files.");
    assert.equal(selectionSummary({}), selectionSummary());
    assert.equal(selectionSummary(previewContext(1)), "You have selected 1 image.");
    assert.equal(selectionSummary(previewContext(2)), "You have selected 2 images.");
    assert.equal(selectionSummary({ count: 1, selectedFolders: 1 }),
        "Found 1 image in your selection, including subfolders.");
    assert.equal(selectionSummary({ count: 231, selectedFolders: 2 }),
        "Found 231 images in your selection, including subfolders.");
});

test("page and file cardinalities are separate, including one image", () => {
    assert.equal(outputSummary("combined", previewContext(1)), "1 PDF with 1 page");
    assert.equal(outputSummary("combined", previewContext(12)), "1 PDF with 12 pages");
    assert.equal(outputSummary("separate", previewContext(1)), "1 single-page PDF");
    assert.equal(outputSummary("separate", previewContext(12)), "12 single-page PDFs");
    assert.equal(outputSummary("separate", previewContext(0)), "0 single-page PDFs");
    assert.equal(outputAlternatives(previewContext(0)),
        "Save one PDF with a page for each image, or a single-page PDF per image.");
    assert.equal(outputAlternatives(previewContext(1)),
        "Either option creates the same PDF with 1 page, named after the image.");
    assert.equal(outputAlternatives(previewContext(12)),
        "For this selection: 1 PDF with 12 pages, or 12 single-page PDFs.");
});

test("save guidance follows the actual destination rules for each mode", () => {
    assert.equal(destinationSummary({}, "combined"), "");
    for (const mode of ["combined", "separate"]) {
        assert.equal(destinationSummary(previewContext(1, ["/a/"]), mode), "Save to: /a/");
    }
    const context = previewContext(2, ["/a/", "/b/"]);
    const separate = "Separate PDFs save in each folder you selected, or " +
        "beside each image you selected: 2 folders.";

    assert.equal(destinationSummary(context, "combined"), "Save to: /a/");
    assert.equal(destinationSummary(context, "separate"), separate);
});

test("the form names where the PDFs go, by folder name, or the source folder when none is known", () => {
    const { formSummary } = require("../../../src/core/output-description.js");
    assert.equal(formSummary(previewContext(2), "combined"), "2 images → 1 PDF with 2 pages, saved in the source folder");
    assert.equal(formSummary(previewContext(1, ["/Pictures/One"]), "separate"), "1 image → 1 single-page PDF, saved in One/");
    assert.equal(formSummary(previewContext(1, ["/"]), "combined"), "1 image → 1 PDF with 1 page, saved in /");
    assert.equal(formSummary(previewContext(2, ["/a/One", "/b/Two"]), "separate"), "2 images → 2 single-page PDFs, saved in 2 folders");
});

test("both previews predict work from the admitted source order despite equivalent output names", () => {
    const { documentPlan } = require("../../../src/core/document-plan.js");
    const images = [
        { originalName: "lake.png", folder: "/Ordered/" },
        { originalName: "Lake.jpg", folder: "/Ordered/" },
        { originalName: "route.png", folder: "/Selected/" }
    ];
    const context = selectionContext({ images, selectedFolders: 1 });
    assert.deepEqual(context.previews, {
        combined: { documents: 1, pages: 3, folders: ["/Ordered/"] },
        separate: { documents: 3, pages: 3, folders: ["/Ordered/", "/Selected/"] }
    });
    const combined = documentPlan({ mode: "combined" }, images, "20261130_000000");
    assert.equal(combined[0].destination, "/Ordered/Images 2026-11-30 at 00.00.00.pdf");
    const separate = documentPlan({ mode: "separate" }, images, "20261130_000000", { nameGroups: [0, 0, 1] });
    assert.deepEqual(separate.map(({ destination }) => destination),
        ["/Ordered/lake-png.pdf", "/Ordered/Lake-jpg.pdf", "/Selected/route.pdf"]);
    assert.equal(outputSummary("combined", previewContext(0)), "0 PDFs with 0 pages");
});
