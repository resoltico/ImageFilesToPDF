"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");
const { inspectModule } = require("../ports/inspect-module.cjs");
const { formDetails } = require("../../../src/finder/quick-action/save-destination.js");
const { defaultAnswers, formSpec } = require("../../../src/finder/quick-action/settings-model.js");
const { previewContext } = require("../ports/preview-context.cjs");

const { openDraft } = inspectModule(require.resolve("../../../src/finder/quick-action/conversion-form.js"), ["openDraft"]);

function controls() {
    return { destination: { title: "", setAccessibilityHelp(help) { this.accessibilityHelp = help; } }, filename: {} };
}

test("the form shows selection context before preview and the review step afterward", () => {
    assert.equal(formDetails("Destination: Beside Sources", "One selected image will become a PDF.", undefined, false),
        "Destination: Beside Sources\n\nOne selected image will become a PDF.");
    assert.equal(formDetails("PDF preview", "One selected image will become a PDF.", "Settings help.", true), "PDF preview");
    assert.equal(formDetails("Destination: Beside Sources", undefined, undefined, false), "Destination: Beside Sources");
    const details = { string: "" };
    const primary = { title: "", enabled: true };
    const header = { buttons: { objectAtIndex: () => primary } };
    let committedMode = "combined";
    const modal = () => ({
        built: { details: { documentView: details }, controls: controls() },
        alert: header,
        setRowVisible() { return undefined; },
        showProblems() { return undefined; },
        answers(commit = true) { return { quality: "82", mode: commit ? committedMode : "combined", filename: "Abandoned.pdf" }; },
        run() { return 1000; }
    });
    const bridge = { ns: {}, objc: { unwrap: (value) => value } };
    const form = openDraft(bridge, { rows: [], selectionDetails: { combined: "One selected image will become a PDF." } }, {}, modal);
    form.show("Destination: Beside Sources", "Preview");
    assert.equal(header.informativeText, "Choose the settings and destination, then preview.");
    assert.equal(details.string, "Destination: Beside Sources\n\nOne selected image will become a PDF.");
    form.show("Destination: Beside Sources\n\nPDF preview", "Create");
    assert.equal(header.informativeText, "Review, then Create.");
    assert.equal(details.string, "Destination: Beside Sources\n\nPDF preview");
    form.show("Exact destination details", "Preview", undefined, { destinationKind: "file", problems: [{ code: "output-exists" }] });
    assert.equal(header.informativeText, "The requested PDF already exists. Choose a different PDF filename or folder.");
    committedMode = "separate";
    const changed = form.show("", "Create", undefined, { destinationKind: "file" });
    assert.deepEqual([changed.modeChanged, changed.answers.filename], [true, "Images.pdf"]);
});

test("live Finder edits keep the margin explanation and replace stale review instructions", () => {
    const bridge = { ns: {}, objc: { unwrap: (value) => value } };
    const details = { string: "" };
    const primary = { title: "", enabled: true };
    const instructions = [];
    const header = {
        buttons: { objectAtIndex: () => primary },
        get informativeText() { return instructions.at(-1); },
        set informativeText(text) { instructions.push(text); }
    };
    const spec = formSpec(defaultAnswers(), [], previewContext(2, ["/Sources/"]));
    let edits = { marginPercent: "5" };
    const modal = () => ({
        built: { details: { documentView: details }, controls: controls() },
        alert: header,
        setRowVisible() { return undefined; },
        showProblems() { return undefined; },
        answers() { return defaultAnswers(); },
        run(changed) {
            changed({ ...defaultAnswers(), ...edits });
            return 1000;
        }
    });
    const form = openDraft(bridge, spec, {}, modal);
    for (const label of ["Preview", "Create"]) {
        form.show("Opening text", label, () => ({ label: "Preview", note: "Destination: /Chosen", destinationKind: "directory" }),
            { destinationKind: "directory" });
        const [destination, explanation, ...extra] = details.string.split("\n\n");
        assert.equal(destination, "Destination: /Chosen");
        assert.match(explanation, /percentage of the page’s shorter side/u);
        assert.deepEqual(extra, []);
        assert.equal(header.informativeText, "Choose the settings and destination, then preview.");
    }

    edits = { mode: "separate" };
    form.show("Opening text", "Preview", () => ({ label: "Preview", note: "Destination: Beside Sources", destinationKind: "beside-sources" }));
    assert.match(details.string, /2 single-page PDFs/u);
    assert.match(details.string, /percentage of the page’s shorter side/u);
    assert.deepEqual(instructions, ["Choose the settings and destination, then preview.", "Review, then Create.",
        "Choose the settings and destination, then preview."]);
});
