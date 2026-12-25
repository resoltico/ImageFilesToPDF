"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { createFakeApp } = require("../ports/fake-app.cjs");

test("interactive completion returns undefined and creates no text results", () => {
    const { reportResult } = require("../../../src/finder/quick-action/reporting.js");
    const app=createFakeApp();
    assert.equal(reportResult(app,{state:"complete",documents:[],rejected:[],issues:[],diagnostics:[],elapsedMs: 0}),undefined);
});

test("empty selections explain how to select sources in both interfaces",()=>{
    const { reportNoImages } = require("../../../src/finder/quick-action/reporting.js");
    const { describeNoImages } = require("../../../src/core/run-report.js");
    assert.match(describeNoImages([]),/No images selected/u);
    const app=createFakeApp();
    assert.equal(reportNoImages(app, { documents: [], rejected: [], issues: [], diagnostics: [] }),undefined);
    assert.equal(app.dialogs[0].message, describeNoImages([]));
    assert.equal(app.dialogs[0].message.split("No images selected.").length,2);
    const refused=[{path:"/notes.txt",reason:"unsupported"}];
    reportNoImages(app, { documents: [], rejected: refused, issues: [], diagnostics: [] });
    assert.equal(app.dialogs[1].message.split("Nothing to convert.").length,2);
    assert.match(app.dialogs[1].message,/notes\.txt: unsupported/u);
});

test("the no-images report is dismissed with OK", () => {
    const { reportNoImages } = require("../../../src/finder/quick-action/reporting.js");
    const buttons = [];
    reportNoImages({ displayDialog(text, options) { buttons.push(options.buttons); return { buttonReturned: "OK" }; } }, { documents: [], rejected: [], issues: [], diagnostics: [] });
    assert.deepEqual(buttons.at(-1), ["OK"]);
});

test("the no-images report exposes diagnostics and Back restores the same report", () => {
    const { reportNoImages } = require("../../../src/finder/quick-action/reporting.js");
    const result = { documents: [], rejected: [], issues: [{ code: "no-images" }],
        diagnostics: [{ code: "observer-fault", message: "Panel close failed." }] };
    const seen = [];
    const answers = ["Details", "Back", "OK"];
    reportNoImages({ displayDialog(text, options) {
        seen.push({ text, buttons: options.buttons });
        assert.ok(answers.length);
        return { buttonReturned: answers.shift() };
    } }, result);
    assert.deepEqual(seen.map(({ buttons }) => buttons), [["Details", "OK"], ["Back"], ["Details", "OK"]]);
    assert.match(seen[0].text, /^No images selected\./u);
    assert.match(seen[1].text, /Panel close failed\./u);
    assert.equal(seen[2].text, seen[0].text);
});

test("preview, successful completion and no-images presentation use the same omission wording", () => {
    const { previewText } = require("../../../src/finder/quick-action/save-destination.js");
    const { reportNoImages, reportResult } = require("../../../src/finder/quick-action/reporting.js");
    const { DEFAULT_SETTINGS } = require("../../../src/core/settings.js");
    const app = createFakeApp();
    const selection = { duplicates: [{ path: "/album/b.png", admitted: "/album/a.png", kind: "image" }],
        skipped: [{ path: "/album/.quiet.png", code: "hidden" }], rejected: [], diagnostics: [] };
    const preview = previewText({ settings: DEFAULT_SETTINGS, documents: [], rasterBudgetLimitedPages: 2 }, selection);
    assert.match(preview, /100 megapixel raster budget for 2 pages/u);
    const saved = { state: "saved", sources: ["/album/a.png"], target: { kind: "automatic", path: "/album/a.pdf" }, embeddedSourceMetadata: 0, output: "/album/a.pdf", pages: 1, issues: [] };
    reportResult(app, { ...selection, state: "complete", documents: [saved], issues: [] });
    reportNoImages(app, { ...selection, documents: [], issues: [] });
    for (const detail of [preview, ...app.dialogs.map(({ message }) => message)]) {
        assert.match(detail, /Duplicate \/album\/b\.png \(using \/album\/a\.png\)\./u);
        assert.match(detail, /1 hidden item skipped\./u);
    }
    assert.deepEqual(app.dialogs[0].options.buttons, ["Show in Finder", "OK"]);
});

test("Finder no-images explains that a repeated refused folder was considered only once", () => {
    const { reportNoImages } = require("../../../src/finder/quick-action/reporting.js");
    const app = createFakeApp();
    const path = "/album/empty";
    reportNoImages(app, {
        duplicates: [{ path, admitted: path, kind: "folder" }],
        rejected: [{ path, code: "empty-folder", reason: "This folder contains no supported images." }], documents: [], issues: [], diagnostics: []
    });
    const [{ message }] = app.dialogs;
    assert.match(message, /Repeated folder \/album\/empty\. Only the first selection was considered\./u);
    assert.doesNotMatch(message, /\(using /u);
});
