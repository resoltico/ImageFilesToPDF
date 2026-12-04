"use strict";
const { IssueError } = require("./errors.js");
const { normalizeColor } = require("./color.js");
const { issueMessage, issueMessages, message } = require("./messages.js");
const { PAGE_DEFINITIONS, MINIMUM_RESOLUTION_LIMIT, MAXIMUM_RESOLUTION_LIMIT, MINIMUM_QUALITY, MAXIMUM_QUALITY } = require("./limits.js");

const PDF_MODE = Object.freeze({ combined: "combined", separate: "separate" });

const SETTINGS_SCHEMA = Object.freeze({
    mode: { kind: "choice", name: "PDF files", default: PDF_MODE.combined, choices: [
        { value: PDF_MODE.combined, label: "One PDF — one image per page" }, { value: PDF_MODE.separate, label: "Separate PDFs — one page per image" }
    ] },
    imageMetadata: { kind: "choice", name: "Image metadata", default: "strip", choices: [
        { value: "preserve", label: "Keep when the original JPEG can be used" }, { value: "strip", label: "Strip image metadata" }
    ] },
    paperSize: { kind: "choice", name: "Paper size", default: "A4", choices: Object.entries(PAGE_DEFINITIONS).map(([value, definition]) => ({ value, label: definition.label })) },
    orientation: { kind: "choice", name: "Orientation", default: "Portrait", choices: ["Portrait", "Landscape"].map((value) => ({ value, label: value })) },
    resolutionLimit: { kind: "integer", name: "Maximum resolution", default: 300, minimum: MINIMUM_RESOLUTION_LIMIT, maximum: MAXIMUM_RESOLUTION_LIMIT, unit: "ppi" },
    quality: { kind: "integer", name: "JPEG quality", default: 82, minimum: MINIMUM_QUALITY, maximum: MAXIMUM_QUALITY, description: "JPEG re-encoding only" },
    background: { kind: "color", name: "Page background", default: "#FFFFFF", formHint: message("settingsColorFormHint"), description: message("settingsColorValue"), choices: [
        { name: "White", value: "#FFFFFF" }, { name: "Black", value: "#000000" },
        { name: "Purple", value: "#8E79E0" }, { name: "Dark blue", value: "#204486" }
    ] }
});
const SETTINGS_FIELDS = Object.keys(SETTINGS_SCHEMA);
const DEFAULT_SETTINGS = Object.freeze(Object.fromEntries(SETTINGS_FIELDS.map((field) => [field, SETTINGS_SCHEMA[field].default])));

function settingProblem(field, code, id, params = {}) {
    const subject = SETTINGS_SCHEMA[field].name;
    const messageParams = { ...params, subject };
    return { field, code, stage: "settings", params, message: message(id, messageParams), messageId: id, messageParams };
}

function settingValueIssue(field, value) {
    const rule = SETTINGS_SCHEMA[field];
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

function settingType(value) {
    if (value === null) { return "null"; }
    return Array.isArray(value) ? "array" : typeof value;
}

function settingIssue(field, value) {
    const issue = settingValueIssue(field, value);
    if (value === undefined) { return { ...issue, diagnostic: { missing: true } }; }
    const expectedType = SETTINGS_SCHEMA[field].kind === "integer" ? "number" : "string";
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

function validateSettings(input, { partial = false, fields = SETTINGS_FIELDS } = {}) {
    if (!input || typeof input !== "object" || Array.isArray(input)) {
        return { issues: [issueMessage("object", "settings", "settingsObject")] };
    }
    const issues = Object.keys(input).filter((key) => !fields.includes(key))
        .map((field) => ({ field, ...issueMessage("unknown", "settings", "settingsUnknownField", { field }) }));
    const present = partial ? fields.filter((field) => Object.hasOwn(input, field)) : fields;
    for (const field of present) {
        const issue = settingIssue(field, input[field]);
        if (issue) { issues.push(issue); }
    }
    return issues.length > 0 ? { issues } : { issues: [], settings: Object.fromEntries(present.map((field) =>
        [field, SETTINGS_SCHEMA[field].kind === "color" ? normalizeColor(input[field]) : input[field]])) };
}

function normalizeSettings(input) {
    const result = validateSettings(input);
    if (result.issues.length > 0) {
        const error = new IssueError(issueMessages(result.issues), { issues: result.issues });
        throw error;
    }
    return result.settings;
}

function isSeparateMode(settings) { return settings.mode === PDF_MODE.separate; }
module.exports = { PDF_MODE, SETTINGS_SCHEMA, DEFAULT_SETTINGS, SETTINGS_FIELDS, settingIssue, presentSettingIssue, validateSettings, normalizeSettings, isSeparateMode };
