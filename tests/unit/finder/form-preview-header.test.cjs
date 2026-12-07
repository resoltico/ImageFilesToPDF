"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");
const { inspectModule } = require("../ports/inspect-module.cjs");
const { formDetails } = require("../../../src/finder/quick-action/save-destination.js");

const { openDraft } = inspectModule(require.resolve("../../../src/finder/quick-action/conversion-form.js"), ["openDraft"]);

test("the form shows selection context before preview and the review step afterward", () => {
    assert.equal(formDetails("Destination: Beside Sources", "One selected image will become a PDF.", false),
        "Destination: Beside Sources\n\nOne selected image will become a PDF.");
    assert.equal(formDetails("PDF preview", "One selected image will become a PDF.", true), "PDF preview");
    assert.equal(formDetails("Destination: Beside Sources", undefined, false), "Destination: Beside Sources");
    const details = { string: "" };
    const primary = { title: "", enabled: true };
    const header = { buttons: { objectAtIndex: () => primary } };
    const modal = () => ({
        built: { details: { documentView: details }, controls: { destination: { title: "" } } },
        alert: header,
        setRowVisible() { return undefined; },
        showProblems() { return undefined; },
        answers() { return { quality: "82", mode: "combined" }; },
        run() { return 1000; }
    });
    const bridge = { ns: {}, objc: { unwrap: (value) => value } };
    const form = openDraft(bridge, { rows: [], fullDetail: "One selected image will become a PDF." }, {}, modal);
    form.show("Destination: Beside Sources", "Preview", undefined, { filenameVisible: false });
    assert.equal(header.informativeText, "Choose the settings and destination, then preview.");
    assert.equal(details.string, "Destination: Beside Sources\n\nOne selected image will become a PDF.");
    form.show("Destination: Beside Sources\n\nPDF preview", "Create", undefined, { filenameVisible: false, ready: true });
    assert.equal(header.informativeText, "Review, then Create.");
    assert.equal(details.string, "Destination: Beside Sources\n\nPDF preview");
});
