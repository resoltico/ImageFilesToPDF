"use strict";
const { previewContext } = require("../ports/preview-context.cjs");
const { inspectModule } = require("../ports/inspect-module.cjs");
const assert = require("node:assert/strict");
const test = require("node:test");
const { formSpec, defaultAnswers } = require("../../../src/finder/quick-action/settings-model.js");
const { invitation } = inspectModule(require.resolve("../../../src/finder/quick-action/settings-model.js"), ["invitation"]);
test("summary follows grouping and retains complete save locations", () => {
    const context = previewContext(2, ["/Pictures/One/", "/Pictures/Two/"]);
    const first = formSpec(defaultAnswers(), [], context);
    assert.equal(first.fullDetail, "2 images → 1 PDF with 2 pages, saved in One/\n\nSave locations:\n/Pictures/One/");
    const second = formSpec({ ...defaultAnswers(), mode: "separate" }, [], context);
    assert.equal(second.fullDetail, "2 images → 2 single-page PDFs, saved in 2 folders\n\nSave locations:\n/Pictures/One/\n/Pictures/Two/");
    assert.equal(first.summaryDetails.separate, second.fullDetail);
});
test("an unknown selection count is not invented", () => { assert.equal(invitation(), "Choose the PDF settings."); });
test("validation does not replace the output preview", () => {
    const spec = formSpec(defaultAnswers(), [{key:"quality",message:"JPEG quality is invalid"}], previewContext(1));
    assert.equal(spec.detail, "Correct the highlighted setting, listed below.");
    assert.match(spec.fullDetail, /^JPEG quality is invalid\n\n1 image → 1 PDF with 1 page/u);
    for (const note of Object.values(spec.summaryDetails)) { assert.match(note, /^JPEG quality is invalid\n\n1 image → /u, "switching mode keeps the problems"); }
});

test("number prompts give their range, and their unit only when they have one", () => {
    const { CONTROLS } = require("../../../src/finder/quick-action/settings-model.js");
    assert.match(CONTROLS.quality.prompt, /^JPEG quality \(\d+–\d+\):$/u);
    assert.match(CONTROLS.resolutionLimit.prompt, /^Maximum resolution \(\d+–\d+ ppi\):$/u);
    assert.deepEqual(CONTROLS.quality.choices, []);
});

test("a combined PDF with no known folder lists no save location", () => {
    assert.equal(invitation(previewContext(1), "combined"), "1 image → 1 PDF with 1 page, saved in the source folder");
    assert.equal(invitation(previewContext(1), "separate"), "1 image → 1 single-page PDF, saved in the source folder");
});
