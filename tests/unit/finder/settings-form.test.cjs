"use strict";
const { previewContext } = require("../ports/preview-context.cjs");
const { inspectModule } = require("../ports/inspect-module.cjs");

const assert = require("node:assert/strict");
const test = require("node:test");
const { collectViaForm } = inspectModule(require.resolve("../../../src/finder/quick-action/settings-form.js"), ["collectViaForm"]);
const { defaultAnswers } = require("../../../src/finder/quick-action/settings-model.js");

const BRIDGE = { objc: {}, ns: {} };

/*
 * Stands in for the AppKit form: answers each presentation in turn, and
 * records the spec it was shown so a redisplay can be inspected.
 */
function scripted(outcomes) {
    const seen = [];
    const present = (bridge, spec) => {
        seen.push(spec);

        return outcomes.shift();
    };

    present.seen = seen;

    return present;
}

test("the form's answers become the settings", () => {
    const present = scripted([{ answers: defaultAnswers() }]);

    assert.deepEqual(collectViaForm(BRIDGE, present).settings, {
        paperSize: "A4",
        orientation: "Portrait", marginPercent: "0",
        mode: "combined", imageMetadata: "strip",
        background: "#FFFFFF",
        resolutionLimit: 300,
        quality: 82
    });
    assert.equal(present.seen.length, 1, "one good answer needs one form");
    assert.match(
        present.seen[0].fullDetail,
        /Choose the PDF settings/u,
        "the first form has nothing to complain about yet"
    );

    // The first form opens on the defaults rather than on nothing: an empty
    // row has no selection to answer with and nothing to leave alone.
    assert.deepEqual(
        present.seen[0].rows.map((row) => [row.key, row.value, row.invalid]),
        [["mode", "combined", false], ["imageMetadata", "strip", false], ["paperSize", "A4", false], ["orientation", "Portrait", false],
        ["marginPercent", "0", false], ["fitMode", "fit", false],
            ["background", "#FFFFFF", false], ["resolutionLimit", "300", false], ["quality", "82", false],
            ["customWidthMicrometres", "", false], ["customHeightMicrometres", "", false], ["physicalPpi", "", false]]
    );
});

test("a bad answer redisplays the form with the problem and the rest intact", () => {
    const typed = { ...defaultAnswers(), paperSize: "Letter", resolutionLimit: "nope" };
    const present = scripted([
        { answers: typed },
        { answers: { ...typed, resolutionLimit: "600" } }
    ]);
    const { settings } = collectViaForm(BRIDGE, present);

    assert.equal(settings.resolutionLimit, 600);
    assert.equal(settings.paperSize, "Letter", "the good answers must survive");
    assert.equal(present.seen.length, 2);

    const [, redisplayed] = present.seen;
    const paperRow = redisplayed.rows.find((row) => row.key === "paperSize");

    assert.equal(redisplayed.detail, "Correct the highlighted setting, listed below.");
    assert.match(redisplayed.fullDetail, /^Maximum resolution must be a whole number from 72 to 1,017/u);
    assert.equal(paperRow.value, "Letter");
});

test("canceling the form cancels the run", () => {
    assert.throws(
        () => collectViaForm(BRIDGE, scripted([{ canceled: true }])),
        /Stopped\./u
    );
});

test("a form that could not be presented is not an answer", () => {
    assert.deepEqual(collectViaForm(BRIDGE, scripted([null])), { answers: defaultAnswers() });
});

test("a remembered run is what the form opens on", () => {
    // The same answers the stepwise path is given, in the control each one
    // belongs to -- so which front end asked is not something a person's
    // settings depend on.
    const present = scripted([{ answers: defaultAnswers() }]);
    const answers = {
        ...defaultAnswers(),
        background: "#C7DAE8",
        resolutionLimit: "600"
    };

    collectViaForm(BRIDGE, present, { context: previewContext(3), answers });

    const [{ rows }] = present.seen;

    assert.equal(rows.find((row) => row.key === "background").value, "#C7DAE8");
    assert.equal(rows.find((row) => row.key === "resolutionLimit").value, "600");
});

test("optional preference diagnostics reach the run without changing valid settings",()=>{
    const {chooseSettings}=require("../../../src/finder/quick-action/settings-form.js");
    const {createFakeApp}=require("../ports/fake-app.cjs");
    for(const diagnostics of [undefined,[{code:"preferences-write",message:"denied"}]]) {
        const context={diagnostics:[]};
        const memory={recall:()=>undefined,remember:()=>undefined,...(diagnostics?{diagnostics}:{})};
        const result=chooseSettings(createFakeApp(),context,{openMemory:()=>memory,bridge:BRIDGE,present:()=>({answers:defaultAnswers()})});
        assert.equal(result.mode,"combined");assert.deepEqual(context.diagnostics,diagnostics??[]);
    }
});

test("destination-enabled form continues to the engine preview instead of creating", () => {
    const { formSpec } = require("../../../src/finder/quick-action/settings-model.js");
    const spec = formSpec(defaultAnswers(), [], { destinationReview: true });
    assert.equal(spec.detail, "Choose the page settings to continue.");
    assert.deepEqual(spec.buttons, ["Continue", "Cancel"]);
});
