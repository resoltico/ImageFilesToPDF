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
    assert.equal(reportNoImages(app, { rejected: [], diagnostics: [] }),undefined);
    assert.equal(app.dialogs[0].message, describeNoImages([]));
    assert.equal(app.dialogs[0].message.split("No images selected.").length,2);
    const refused=[{path:"/notes.txt",reason:"unsupported"}];
    reportNoImages(app, { rejected: refused, diagnostics: [] });
    assert.equal(app.dialogs[1].message.split("Nothing to convert.").length,2);
    assert.match(app.dialogs[1].message,/notes\.txt: unsupported/u);
});

test("the no-images report is dismissed with OK", () => {
    const { reportNoImages } = require("../../../src/finder/quick-action/reporting.js");
    const buttons = [];
    reportNoImages({ displayDialog(text, options) { buttons.push(options.buttons); return { buttonReturned: "OK" }; } }, { rejected: [], diagnostics: [] });
    assert.deepEqual(buttons.at(-1), ["OK"]);
});

test("an empty selection reports retained workspace diagnostics with their canonical path", () => {
    const { reportNoImages } = require("../../../src/finder/quick-action/reporting.js");
    const app = createFakeApp();
    reportNoImages(app, { rejected: [], diagnostics: [{ code: "workspace-retained", stage: "workspace", message: "Owned files were retained.", diagnostic: { path: "/work/run-A12345" } }] });
    const output = app.dialogs.map(({ message }) => message).join("\n");
    assert.match(output, /Temporary work:\nOwned files were retained\.\n\/work\/run-A12345/u);
    assert.doesNotMatch(output, /Finder[^]*?\.Temporary work:/u);
});

test("preview, successful completion and no-images presentation use the same omission wording", () => {
    const { previewText } = require("../../../src/finder/quick-action/save-destination.js");
    const { reportNoImages, reportResult } = require("../../../src/finder/quick-action/reporting.js");
    const { DEFAULT_SETTINGS } = require("../../../src/core/settings.js");
    const app = createFakeApp();
    const selection = { duplicates: [{ path: "/album/b.png", admitted: "/album/a.png", kind: "image" }],
        skipped: [{ path: "/album/.quiet.png", code: "hidden" }], rejected: [], diagnostics: [] };
    const preview = previewText({ settings: DEFAULT_SETTINGS, documents: [], provisionalNames: false }, selection);
    const saved = { state: "saved", sources: ["/album/a.png"], intended: "/album/a.pdf", output: "/album/a.pdf", pages: 1, issues: [] };
    reportResult(app, { ...selection, state: "complete", documents: [saved], issues: [] });
    reportNoImages(app, selection);
    for (const detail of [preview, ...app.dialogs.map(({ message }) => message)]) {
        assert.match(detail, /Duplicate \/album\/b\.png \(using \/album\/a\.png\)\./u);
        assert.match(detail, /Skipped \/album\/\.quiet\.png — This item is hidden\./u);
    }
    assert.deepEqual(app.dialogs[0].options.buttons, ["Show in Finder", "OK"]);
});

test("Finder no-images explains that a repeated refused folder was considered only once", () => {
    const { reportNoImages } = require("../../../src/finder/quick-action/reporting.js");
    const app = createFakeApp();
    const path = "/album/empty";
    reportNoImages(app, {
        duplicates: [{ path, admitted: path, kind: "folder" }],
        rejected: [{ path, code: "empty-folder", reason: "This folder contains no supported images." }], diagnostics: []
    });
    const [{ message }] = app.dialogs;
    assert.match(message, /Repeated folder \/album\/empty\. Only the first selection was considered\./u);
    assert.doesNotMatch(message, /\(using /u);
});
