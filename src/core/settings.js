"use strict";
const { IssueError } = require("./errors.js");
const { normalizeColor } = require("./color.js");
const { issueMessage, issueMessages, message } = require("./messages.js");
const { PAGE_DEFINITIONS, MINIMUM_CUSTOM_EDGE, MAXIMUM_CUSTOM_EDGE, MINIMUM_RESOLUTION_LIMIT, MAXIMUM_RESOLUTION_LIMIT,
    MINIMUM_QUALITY, MAXIMUM_QUALITY } = require("./limits.js");

const PDF_MODE = Object.freeze({ combined: "combined", separate: "separate" });
const FIT_MODE = Object.freeze({ fit: "fit", noEnlargement: "fit-no-enlargement", actual: "actual-size", fill: "fill-crop" });
const CUSTOM_PAPER = "Custom";
const CUSTOM_DIMENSIONS = Object.freeze(["customWidthMicrometres", "customHeightMicrometres"]);
const CONDITIONAL_SETTINGS = Object.freeze([
    { field: "paperSize", value: CUSTOM_PAPER, requires: CUSTOM_DIMENSIONS },
    { field: "fitMode", value: FIT_MODE.actual, requires: ["physicalPpi"] }
]);
const MM_INPUT = { unit: "µm", inputUnit: "mm", inputScale: 1000 };

const GROUPING_SETTING = { kind: "choice", name: message("settingPdfFiles"), default: PDF_MODE.combined, choices: [
    { value: PDF_MODE.combined, label: message("settingCombined") }, { value: PDF_MODE.separate, label: message("settingSeparate") }
] };
const SETTINGS_SCHEMA = Object.freeze({
    imageMetadata: { kind: "choice", name: message("settingImageMetadata"), default: "strip", choices: [
        { value: "preserve", label: message("settingKeepMetadata") }, { value: "strip", label: message("settingStripMetadata") }
    ] },
    paperSize: { kind: "choice", name: message("settingPaperSize"), default: "A4",
        choices: [...Object.entries(PAGE_DEFINITIONS).map(([value, definition]) => ({ value, label: definition.label })),
            { value: CUSTOM_PAPER, label: message("settingCustomPaper") }] },
    orientation: { kind: "choice", name: message("settingOrientation"), default: "Portrait",
        choices: ["Portrait", "Landscape", "Auto"].map((value) => ({ value, label: value })) },
    marginPercent: { kind: "choice", name: message("settingMargin"), default: "0", unit: "%", formHint: message("settingMarginHint"),
        description: message("settingMarginRule"), choices: [
            { value: "0", label: message("settingMarginNone") }, { value: "5", label: message("settingMarginFive") }
        ] },
    resolutionLimit: { kind: "integer", name: message("settingResolution"), default: 300, minimum: MINIMUM_RESOLUTION_LIMIT, maximum: MAXIMUM_RESOLUTION_LIMIT, unit: "ppi" },
    quality: { kind: "integer", name: message("settingQuality"), default: 82, minimum: MINIMUM_QUALITY, maximum: MAXIMUM_QUALITY, description: message("settingQualityScope") },
    background: { kind: "color", name: message("settingBackground"), default: "#FFFFFF", formHint: message("settingsColorFormHint"), choices: [
        { name: message("colorWhite"), value: "#FFFFFF" }, { name: message("colorBlack"), value: "#000000" },
        { name: message("colorPurple"), value: "#8E79E0" }, { name: message("colorDarkBlue"), value: "#204486" }
    ] },
    fitMode: { kind: "choice", name: message("settingFitMode"), fallback: FIT_MODE.fit, choices: [
        { value: FIT_MODE.fit, label: message("settingFit") }, { value: FIT_MODE.noEnlargement, label: message("settingFitWithoutEnlargement") },
        { value: FIT_MODE.actual, label: message("settingActualSize") }, { value: FIT_MODE.fill, label: message("settingFillCrop") }
    ] },
    [CUSTOM_DIMENSIONS[0]]: { kind: "integer", name: message("settingCustomWidth"), minimum: MINIMUM_CUSTOM_EDGE, maximum: MAXIMUM_CUSTOM_EDGE,
        ...MM_INPUT },
    [CUSTOM_DIMENSIONS[1]]: { kind: "integer", name: message("settingCustomHeight"), minimum: MINIMUM_CUSTOM_EDGE, maximum: MAXIMUM_CUSTOM_EDGE,
        ...MM_INPUT },
    physicalPpi: { kind: "integer", name: message("settingPhysicalPpi"), minimum: MINIMUM_RESOLUTION_LIMIT, maximum: MAXIMUM_RESOLUTION_LIMIT, unit: "ppi" }
});
const EFFECTIVE_SETTINGS = Object.freeze({ mode: GROUPING_SETTING, ...SETTINGS_SCHEMA });
const SETTINGS_FIELDS = Object.keys(EFFECTIVE_SETTINGS);
const DEFAULT_SETTINGS = Object.freeze(Object.fromEntries(SETTINGS_FIELDS.filter((field) => Object.hasOwn(EFFECTIVE_SETTINGS[field], "default"))
    .map((field) => [field, EFFECTIVE_SETTINGS[field].default])));

function settingProblem(field, code, id, params = {}) {
    const subject = EFFECTIVE_SETTINGS[field].name;
    const messageParams = { ...params, subject };
    return { field, code, stage: "settings", params, message: message(id, messageParams), messageId: id, messageParams };
}

function settingValueIssue(field, value) {
    const rule = EFFECTIVE_SETTINGS[field];
    if (rule.kind === "color") {
        try { normalizeColor(value); return null; }
        catch { return settingProblem(field, "color", "settingsColor"); }
    }
    if (rule.kind === "choice") {
        return rule.choices.some((choice) => choice.value === value) ? null
            : settingProblem(field, "choice", "settingsChoice", { choices: rule.choices.map((choice) => choice.value).join(", ") });
    }
    return Number.isInteger(value) && value >= rule.minimum && value <= rule.maximum ? null
        : settingProblem(field, "integer", "settingsInteger", { minimum: rule.minimum, maximum: rule.maximum });
}

function numberSettingFromText(field, text) {
    const { inputScale } = EFFECTIVE_SETTINGS[field];
    if (!inputScale) { return /^\d+$/u.test(text) ? Number(text) : NaN; }
    const match = /^(?<whole>\d+)(?:\.(?<fraction>\d{1,3}))?$/u.exec(text);
    if (!match) { return NaN; }
    const places = String(inputScale).length - 1;
    const { whole, fraction = "" } = match.groups;
    return Number(whole) * inputScale + Number(fraction.padEnd(places, "0"));
}

function settingType(value) {
    if (value === null) { return "null"; }
    return Array.isArray(value) ? "array" : typeof value;
}

function settingIssue(field, value) {
    const issue = settingValueIssue(field, value);
    if (value === undefined) { return { ...issue, diagnostic: { missing: true } }; }
    const expectedType = EFFECTIVE_SETTINGS[field].kind === "integer" ? "number" : "string";
    const actualType = settingType(value);
    return actualType === expectedType ? issue : { ...issue, diagnostic: { expectedType, actualType } };
}

function presentSettingIssue(issue, subject, json = false) {
    const { field, code, diagnostic } = issue;
    if (!field) { return issue; }
    const facts = { ...issue.params };
    let id = issue.messageId;
    if (json && code === "unknown") { id = "settingsUnknownKey"; facts.key = JSON.stringify(field); }
    else if (json && diagnostic?.missing) { id = "settingsMissing"; }
    else if (json && diagnostic?.expectedType) {
        id = "settingsType";
        const { expectedType, actualType } = diagnostic;
        const description = actualType === "null" ? "null" : `${["array", "object"].includes(actualType) ? "an" : "a"} ${actualType}`;
        Object.assign(facts, { expectedType, description });
    }
    const messageParams = { ...facts, subject };
    return { ...issue, message: message(id, messageParams), messageId: id, messageParams };
}

function validate(input, fields, partial) {
    if (!input || typeof input !== "object" || Array.isArray(input)) {
        return { issues: [issueMessage("object", "settings", "settingsObject")] };
    }
    const issues = Object.keys(input).filter((key) => !fields.includes(key))
        .map((field) => ({ field, ...issueMessage("unknown", "settings", "settingsUnknownField", { field }) }));
    const present = fields.filter((field) => Object.hasOwn(input, field) || !partial && Object.hasOwn(DEFAULT_SETTINGS, field));
    for (const field of present) {
        const issue = settingIssue(field, input[field]);
        if (issue) { issues.push(issue); }
    }
    const [width, height] = CUSTOM_DIMENSIONS;
    if (Object.hasOwn(input, width) !== Object.hasOwn(input, height)) {
        issues.push(settingProblem(Object.hasOwn(input, width) ? height : width, "combination", "settingsCustomPair"));
    }
    if (!partial) {
        for (const { field, value, requires } of CONDITIONAL_SETTINGS) {
            const choice = EFFECTIVE_SETTINGS[field].choices.find((item) => item.value === value).label;
            for (const required of requires) {
                const applies = input[field] === value;
                if (applies !== Object.hasOwn(input, required)) {
                    issues.push(settingProblem(required, "combination", applies ? "settingsRequiredForChoice" : "settingsOnlyForChoice", { choice }));
                }
            }
        }
    }
    const retained = partial ? present : present.filter((field) => input[field] !== EFFECTIVE_SETTINGS[field].fallback);
    return issues.length > 0 ? { issues } : { issues: [], settings: Object.fromEntries(retained.map((field) =>
        [field, EFFECTIVE_SETTINGS[field].kind === "color" ? normalizeColor(input[field]) : input[field]])) };
}

function validateSettings(input) { return validate(input, SETTINGS_FIELDS, false); }

function validatePageSettings(input, partial = false) { return validate(input, Object.keys(SETTINGS_SCHEMA), partial); }

function normalizeSettings(input) {
    const result = validateSettings(input);
    if (result.issues.length > 0) {
        const error = new IssueError(issueMessages(result.issues), { issues: result.issues });
        throw error;
    }
    return result.settings;
}

function isSeparateMode(settings) { return settings.mode === PDF_MODE.separate; }
module.exports = { PDF_MODE, FIT_MODE, CUSTOM_PAPER, CUSTOM_DIMENSIONS, CONDITIONAL_SETTINGS, SETTINGS_SCHEMA, EFFECTIVE_SETTINGS,
    DEFAULT_SETTINGS, SETTINGS_FIELDS, settingIssue, presentSettingIssue, numberSettingFromText, validatePageSettings, validateSettings, normalizeSettings, isSeparateMode };
