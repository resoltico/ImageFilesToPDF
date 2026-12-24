"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { SETTINGS_FIELDS, SETTINGS_SCHEMA, PDF_MODE } = require("../../../src/core/settings.js");

test("the documented settings order and kinds are canonical", () => {
    assert.deepEqual(SETTINGS_FIELDS, ["mode", "imageMetadata", "paperSize", "orientation", "marginPercent", "resolutionLimit", "quality", "background", "fitMode", "customWidthMicrometres", "customHeightMicrometres", "physicalPpi"]);
    assert.deepEqual(Object.values(SETTINGS_SCHEMA).map((rule) => rule.kind), ["choice", "choice", "choice", "choice", "integer", "integer", "color", "choice", "integer", "integer", "integer"]);
    assert.equal(Object.hasOwn(SETTINGS_SCHEMA, "mode"), false);
    assert.deepEqual(PDF_MODE, { combined: "combined", separate: "separate" });
    assert.equal(SETTINGS_SCHEMA.quality.description, "JPEG re-encoding only");
});

test("the margin accepts only the two exact preset tokens", () => {
    const { DEFAULT_SETTINGS, validatePageSettings } = require("../../../src/core/settings.js");
    assert.equal(DEFAULT_SETTINGS.marginPercent, "0");
    for (const marginPercent of ["0", "5"]) {
        assert.deepEqual(validatePageSettings({ marginPercent }, true), { issues: [], settings: { marginPercent } });
    }
    for (const marginPercent of ["5%", "05", " 5", "2.5", "-1", "50", 5, null, undefined]) {
        assert.equal(validatePageSettings({ marginPercent }, true).issues[0].field, "marginPercent");
    }
});

test("dimensions are supplied as an indivisible layer and mode-specific fields are validated after precedence", () => {
    const { DEFAULT_SETTINGS, validatePageSettings, validateSettings } = require("../../../src/core/settings.js");
    assert.equal(validatePageSettings({ customWidthMicrometres: 100000 }, true).issues[0].code, "combination");
    const dimensions = { customWidthMicrometres: 25000, customHeightMicrometres: 1000000 };
    assert.ok(validatePageSettings(dimensions, true).settings);
    assert.equal(validateSettings({ ...DEFAULT_SETTINGS, ...dimensions }).issues[0].messageId, "settingsOnlyForChoice");
    assert.equal(validateSettings({ ...DEFAULT_SETTINGS, paperSize: "Custom" }).issues[0].messageId, "settingsRequiredForChoice");
    assert.ok(validateSettings({ ...DEFAULT_SETTINGS, paperSize: "Custom", ...dimensions }).settings);
    assert.equal(validateSettings({ ...DEFAULT_SETTINGS, fitMode: "actual-size" }).issues[0].field, "physicalPpi");
    assert.equal(validateSettings({ ...DEFAULT_SETTINGS, fitMode: "fit", physicalPpi: 300 }).issues[0].field, "physicalPpi");
    assert.ok(validateSettings({ ...DEFAULT_SETTINGS, fitMode: "actual-size", physicalPpi: 300 }).settings);
});

test("setting issues preserve GUI wording and carry authoritative missing/type facts", () => {
    const { settingIssue } = require("../../../src/core/settings.js");
    assert.deepEqual(settingIssue("quality", undefined).diagnostic, { missing: true });
    const wrong = settingIssue("resolutionLimit", "300");
    assert.equal(wrong.message, "Maximum resolution must be a whole number from 72 to 1,017.");
    assert.deepEqual(wrong.diagnostic, { expectedType: "number", actualType: "string" });
    assert.deepEqual(settingIssue("mode", null).diagnostic, { expectedType: "string", actualType: "null" });
    assert.deepEqual(settingIssue("mode", []).diagnostic, { expectedType: "string", actualType: "array" });
    assert.deepEqual(settingIssue("background", {}).diagnostic, { expectedType: "string", actualType: "object" });
    assert.equal(settingIssue("quality", 101).diagnostic, undefined, "wrong ranges are not wrong types");
});

test("settings validation carries field facts and adapters supply the subject", () => {
    const { validateSettings, presentSettingIssue } = require("../../../src/core/settings.js");
    const fields = { mode: "many", imageMetadata: "strip", paperSize: "A4", orientation: "Portrait", marginPercent: "0",
        resolutionLimit: "300", quality: 0, background: "blue" };
    const { issues } = validateSettings(fields);
    const [mode, resolution, quality, background] = issues;
    assert.equal(mode.message, "PDF files must be one of: combined, separate.");
    assert.equal(resolution.field, "resolutionLimit");
    assert.deepEqual(resolution.params, { minimum: 72, maximum: 1017 });
    assert.equal(presentSettingIssue(resolution, "--resolution-limit").message,
        "--resolution-limit must be a whole number from 72 to 1,017.");
    assert.equal(presentSettingIssue(resolution, "`resolutionLimit`", true).message,
        "`resolutionLimit` must be a JSON number, not a string.");
    assert.equal(presentSettingIssue(quality, "--quality").message, "--quality must be a whole number from 1 to 100.");
    assert.equal(presentSettingIssue(quality, "`quality`", true).message, "`quality` must be a whole number from 1 to 100.");
    assert.match(background.message, /^Page background must be six hexadecimal digits/u);
    assert.ok(issues.every((issue) => issue.stage === "settings"));
});

test("unknown JSON keys and missing or wrongly typed settings keep their meaning", () => {
    const { validateSettings, validatePageSettings, settingIssue, presentSettingIssue } = require("../../../src/core/settings.js");
    const [unknown] = validatePageSettings({ "quality\n": 17 }, true).issues;
    assert.equal(presentSettingIssue(unknown, "quality", true).message, '"quality\\n" is not a recognized setting.');
    assert.equal(validateSettings({ custom: true }).issues[0].message, "Unknown setting: custom.");
    const [missing] = validateSettings({}).issues;
    assert.equal(presentSettingIssue(missing, "`mode`", true).message, "`mode` is missing.");
    assert.equal(presentSettingIssue(missing, "--mode").message, "--mode must be one of: combined, separate.");
    const [root] = validateSettings(null).issues;
    assert.equal(presentSettingIssue(root, "--settings", true), root);
    for (const [value, description] of [[null, "null"], [[], "an array"], [{}, "an object"], [false, "a boolean"]]) {
        assert.equal(presentSettingIssue(settingIssue("background", value), "`background`", true).message,
            `\`background\` must be a JSON string, not ${description}.`);
    }
});

test("the complete page-settings record requires every field and rejects grouping", () => {
    const { validatePageSettings } = require("../../../src/core/settings.js");
    assert.deepEqual(validatePageSettings({ quality: 23 }, true), { issues: [], settings: { quality: 23 } });
    assert.equal(validatePageSettings({ quality: 23 }).issues[0].field, "imageMetadata");
    assert.equal(validatePageSettings({ quality: 23, mode: "separate" }, true).issues[0].code, "unknown");
});
