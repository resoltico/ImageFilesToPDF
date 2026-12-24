"use strict";
const assert = require("node:assert/strict");
const test = require("node:test");
const { readAnswers, answersFromSettings, readNumber } = require("../../../src/finder/quick-action/settings-model.js");
const { defaultAnswers, formSpec } = require("../../../src/finder/quick-action/settings-model.js");
const { DEFAULT_SETTINGS, validateSettings } = require("../../../src/core/settings.js");
const { CONTROLS } = require("../../../src/finder/quick-action/settings-model.js");

test("Finder custom dimensions round-trip exact micrometres through millimetre answers", () => {
    const saved = { ...DEFAULT_SETTINGS, paperSize: "Custom", customWidthMicrometres: 25001, customHeightMicrometres: 1000000 };
    const answers = answersFromSettings(saved);
    assert.equal(answers.customWidthMicrometres, "25.001");
    assert.deepEqual(readAnswers(answers).settings, saved);
    const invalid = readAnswers({ ...answers, customWidthMicrometres: "25.0001" });
    assert.equal(invalid.problems[0].messageId, "settingsDecimal");
});

test("GUI and canonical JSON share values and issue codes", () => {
    assert.deepEqual(readAnswers(defaultAnswers()).settings, DEFAULT_SETTINGS);
    assert.deepEqual(answersFromSettings(DEFAULT_SETTINGS), defaultAnswers());
    const gui = readAnswers({...defaultAnswers(),resolutionLimit:"1018",quality:"0",background:"purple",paperSize:"Tabloid"});
    const json = validateSettings({...DEFAULT_SETTINGS,resolutionLimit:1018,quality:0,background:"purple",paperSize:"Tabloid"});
    assert.deepEqual(gui.problems.map(({field,code})=>({field,code})),json.issues.map(({field,code})=>({field,code})));
    assert.equal(gui.problems.length,4);
});

for (const resolutionLimit of ["", " ", "abc", "300abc", "abc300", "1e3", "300.5", "-5", "0x10", "1,017", "1\u00a0017"]) {
    test(`GUI numeric lexical refusal ${JSON.stringify(resolutionLimit)}`, () => {
        assert.equal(readAnswers({...defaultAnswers(),resolutionLimit}).problems[0].code,"integer");
        assert.throws(()=>readNumber(resolutionLimit,CONTROLS.resolutionLimit),/Maximum resolution/u);
    });
}

test("numeric boundaries and color normalization pass unchanged", () => {
    for (const resolutionLimit of ["72","1017"," 600 "]) { assert.ok(readAnswers({...defaultAnswers(),resolutionLimit}).settings); }
    for (const quality of ["1","100"]) { assert.ok(readAnswers({...defaultAnswers(),quality}).settings); }
    assert.equal(readAnswers({...defaultAnswers(),background:" c7dae8 "}).settings.background,"#C7DAE8");
    assert.throws(()=>readNumber("101",CONTROLS.quality),/JPEG quality/u);
});

test("canonical popup values round trip without label transport", () => {
    for (const row of formSpec().rows.filter((entry)=>entry.options)) {
        for (const option of row.options) {
            const supplemental = { Custom: { customWidthMicrometres: "100", customHeightMicrometres: "150" }, "actual-size": { physicalPpi: "300" } };
            const result=readAnswers({...defaultAnswers(),[row.key]:option.value??option.label,...supplemental[option.value]});
            assert.ok(result.settings,JSON.stringify(option));
        }
    }
    assert.equal(readAnswers({...defaultAnswers(),paperSize:"US Letter"}).problems[0].code,"choice");
});
