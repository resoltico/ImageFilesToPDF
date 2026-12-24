"use strict";
const assert = require("node:assert/strict");
const test = require("node:test");
const { DEFAULT_SETTINGS, validateSettings, normalizeSettings } = require("../../../src/core/settings.js");
const { PAPER_SIZE, labelOfValue } = require("../../../src/finder/quick-action/settings-model.js");

for (const field of ["resolutionLimit","quality","paperSize","orientation","mode","imageMetadata","background"]) {
    for (const value of [null,true,false,[],{},[300]]) {
        test(`strict ${field} refuses ${JSON.stringify(value)}`,()=>{
            const result=validateSettings({...DEFAULT_SETTINGS,[field]:value});
            assert.equal(result.issues.length,1);
            assert.equal(result.issues[0].field,field);
        });
    }
}

test("quoted and hexadecimal numeric strings and unknown fields are errors",()=>{
    for (const value of ["300","3e2","0x12c"]) {
        assert.equal(validateSettings({...DEFAULT_SETTINGS,resolutionLimit:value}).issues[0].code,"integer");
    }
    assert.equal(validateSettings({...DEFAULT_SETTINGS,resolutionLimit:3e2}).settings.resolutionLimit,300);
    assert.equal(validateSettings({...DEFAULT_SETTINGS,quailty:92}).issues[0].code,"unknown");
    assert.equal(validateSettings({}).issues.length,8);
    for(const value of [null,[],false,0,"settings"]) { assert.equal(validateSettings(value).issues[0].code,"object"); }
});

test("defaults are domain values independent of popup order",()=>{
    const reordered={...PAPER_SIZE,choices:[...PAPER_SIZE.choices].reverse()};
    assert.equal(reordered.defaultValue,"A4");
    assert.equal(labelOfValue(reordered, reordered.defaultValue),"A4");
    assert.deepEqual(normalizeSettings(DEFAULT_SETTINGS),DEFAULT_SETTINGS);
});

test("settings issue records keep stable fields, codes, stages and bounded explanations",()=>{
    assert.deepEqual(validateSettings(null),{issues:[{code:"object",stage:"settings",params:{},message:"Settings must be an object.",messageId:"settingsObject"}]});
    const bad={...DEFAULT_SETTINGS,paperSize:"Tabloid",resolutionLimit:true,background:"purple",typo:1};
    assert.deepEqual(validateSettings(bad).issues,[
        {field:"typo",code:"unknown",stage:"settings",params:{field:"typo"},message:"Unknown setting: typo.",messageId:"settingsUnknownField"},
        {field:"paperSize",code:"choice",stage:"settings",params:{choices:"A4, Letter, A3, A5, Legal, Custom"},messageParams:{subject:"Paper size",choices:"A4, Letter, A3, A5, Legal, Custom"},message:"Paper size must be one of: A4, Letter, A3, A5, Legal, Custom.",messageId:"settingsChoice"},
        {field:"resolutionLimit",code:"integer",stage:"settings",params:{minimum:72,maximum:1017},messageParams:{subject:"Maximum resolution",minimum:72,maximum:1017},message:"Maximum resolution must be a whole number from 72 to 1,017.",messageId:"settingsInteger",diagnostic:{expectedType:"number",actualType:"boolean"}},
        {field:"background",code:"color",stage:"settings",params:{},messageParams:{subject:"Page background"},message:"Page background must be six hexadecimal digits, for example #C7DAE8. The # is optional, and transparency is not supported.",messageId:"settingsColor"}
    ]);
    assert.throws(()=>normalizeSettings(bad),(error)=>error.message===validateSettings(bad).issues.map((issue)=>issue.message).join("\n"));
});
