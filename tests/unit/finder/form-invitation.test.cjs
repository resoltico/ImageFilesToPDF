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
    assert.ok(first.fullDetail.startsWith("2 images → 1 PDF with 2 pages, saved in One/\n\nSave locations:\n/Pictures/One/"));
    assert.match(first.fullDetail, /percentage of the page’s shorter side/u);
    const second = formSpec({ ...defaultAnswers(), mode: "separate" }, [], context);
    assert.ok(second.fullDetail.startsWith("2 images → 2 single-page PDFs, saved in 2 folders\n\nSave locations:\n/Pictures/One/\n/Pictures/Two/"));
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
    assert.match(CONTROLS.resolutionLimit.prompt, /^Maximum resolution \(72–1,017 ppi\):$/u);
    assert.deepEqual(CONTROLS.quality.choices, []);
});

test("a combined PDF with no known folder lists no save location", () => {
    assert.equal(invitation(previewContext(1), "combined"), "1 image → 1 PDF with 1 page, saved in the source folder");
    assert.equal(invitation(previewContext(1), "separate"), "1 image → 1 single-page PDF, saved in the source folder");
});

test("the Finder form formats the whole preview sentence in the passed locale", () => {
    const context = previewContext(123456);
    const render = (locale) => formSpec(defaultAnswers(), [], { ...context, locale }).fullDetail.split("\n\n")[0];
    assert.equal(render("en-IN"), "1,23,456 images → 1 PDF with 1,23,456 pages, saved in the source folder");
    assert.equal(render("fr-FR"), "123,456 images → 1 PDF with 123,456 pages, saved in the source folder");
    assert.equal(context.count, 123456);
});

test("a Finder settings issue keeps its numeric parameters and renders in the dialog locale", () => {
    const { settingIssue } = require("../../../src/core/settings.js");
    const { encodeMessage, decodeMessage } = require("../../../src/finder-wire/protocol.js");
    const issue = settingIssue("resolutionLimit", 1018);
    const event = decodeMessage("engine", encodeMessage("engine", { type: "settings-invalid", issues: [issue] }));
    const [noted] = event.issues;
    const render = (locale) => formSpec(defaultAnswers(), [{ ...noted, key: "resolutionLimit" }], { ...previewContext(1), locale }).fullDetail;
    assert.match(render("en-ZA"), /72 to 1\u00a0017\./u);
    assert.match(render("fr-FR"), /72 to 1,017\./u);
    assert.equal(noted.params.maximum, 1017);
    assert.equal(noted.messageId, "settingsInteger");
});

test("Finder range hints are localized while editable settings contain ungrouped digits", () => {
    const { readAnswers } = require("../../../src/finder/quick-action/settings-model.js");
    const answers = { ...defaultAnswers(), resolutionLimit: "1017" };
    for (const [locale, maximum] of [["en-US", "1,017"], ["en-ZA", "1\u00a0017"], ["fr-FR", "1,017"]]) {
        const spec = formSpec(answers, [], { locale });
        const field = spec.rows.find(({ key }) => key === "resolutionLimit");
        assert.deepEqual([field.hint, field.value, field.maximum], [`72–${maximum} ppi`, "1017", 1017]);
        assert.equal(readAnswers(answers).settings.resolutionLimit, 1017);
    }
});
