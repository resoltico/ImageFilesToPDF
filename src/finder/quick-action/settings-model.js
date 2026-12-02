"use strict";
const { SETTINGS_SCHEMA, SETTINGS_FIELDS, PDF_MODE, validateSettings, settingIssue } = require("../../core/settings.js");
const { normalizeColor } = require("../../core/color.js");
const { APP_NAME } = require("../../core/product.js");
const { formSummary } = require("../../core/output-description.js");
const { displayPath } = require("../../core/display-path.js");

function controlFor(field) {
    const rule = SETTINGS_SCHEMA[field];
    return { field, label: `${rule.name}:`, prompt: rule.kind === "integer" ? `${rule.name} (${rule.minimum}–${rule.maximum}${rule.unit ? ` ${rule.unit}` : ""}):` : `${rule.name}:`, defaultValue: rule.default,
        defaultAnswer: String(rule.default), minimum: rule.minimum, maximum: rule.maximum, hint: rule.formHint,
        get choices() {
            return (rule.choices ?? []).map((choice) => ({ value: choice.value, label: choice.label ?? `${choice.name} (${choice.value})` }));
        }
    };
}
const CONTROLS = {};
for (const field of SETTINGS_FIELDS) { CONTROLS[field] = controlFor(field); }
const PAPER_SIZE = CONTROLS.paperSize;
const BACKGROUND = CONTROLS.background;

function labelsOf(control) {
    return control.choices.map((choice) => choice.label);
}

function labelOfValue(control, value) {
    const chosen = control.choices.find((choice) => choice.value === value);

    if (!chosen) {
        throw new Error(`Unrecognized value: ${value}`);
    }

    return chosen.label;
}

function valueOfLabel(control, label) {
    const chosen = control.choices.find((choice) => choice.label === label);

    if (!chosen) {
        throw new Error(`Unrecognized choice: ${label}`);
    }

    return chosen.value;
}

function rowsFor(kind) {
    return SETTINGS_FIELDS.filter((field) => SETTINGS_SCHEMA[field].kind === kind)
        .map((key) => ({ key, control: CONTROLS[key] }));
}
const CHOICE_ROWS = rowsFor("choice");
const NUMBER_ROWS = rowsFor("integer");

// Every answer is text, as a form holds it; only the numbers are not already.
function answersFromSettings(settings) {
    return Object.fromEntries(SETTINGS_FIELDS.map((field) => [field, String(settings[field])]));
}

function defaultAnswers() {
    return answersFromSettings(Object.fromEntries(SETTINGS_FIELDS.map((field) => [field, SETTINGS_SCHEMA[field].default])));
}

function formRows(answers, invalid) {
    const choices = CHOICE_ROWS.map(({ key, control }) => ({
        key,
        kind: "choice",
        label: control.label,
        value: String(answers[key]),
        invalid: invalid.has(key),
        options: control.choices
    }));

    const { field, label, hint, choices: presets } = BACKGROUND;
    const color = {
        key: field,
        kind: "color",
        label,
        hint,
        value: String(answers[field]),
        invalid: invalid.has(field),
        // Named preset captions retain their canonical RGB values.
        options: presets
    };

    const numbers = NUMBER_ROWS.map(({ key, control }) => ({
        key,
        kind: "number",
        label: control.label,
        hint: control.hint,
        value: String(answers[key]),
        invalid: invalid.has(key),
        minimum: control.minimum,
        maximum: control.maximum
    }));

    return [...choices, color, ...numbers];
}



function numberValue(answer) {
    const text = String(answer).trim();
    return /^\d+$/u.test(text) ? Number(text) : NaN;
}

function readNumber(answer, control) {
    const value = numberValue(answer);
    const issue = settingIssue(control.field, value);
    if (issue) { throw new Error(issue.message); }
    return value;
}

function readColor(answer) { const issue = settingIssue("background", answer); if (issue) { throw new Error(issue.message); } return normalizeColor(answer); }

function readAnswers(answers) {
    const values = { ...answers };
    for (const { key } of NUMBER_ROWS) { values[key] = numberValue(answers[key]); }
    const result = validateSettings(values);
    return result.settings ? { settings: result.settings } : {
        problems: result.issues.map((issue) => ({ ...issue, key: issue.field }))
    };
}


const CREATE_BUTTON = "Create";
const CANCEL_BUTTON = "Cancel";

function invitation(context = {}, mode = PDF_MODE.combined) {
    const folders = context.previews?.[mode].folders ?? [];
    return [formSummary(context, mode), folders.length > 0 ? `Save locations:\n${folders.map(displayPath).join("\n")}` : ""].filter(Boolean).join("\n\n");
}

// The message line names what to do; the scrollable note lists each problem before the usual note.
function correctionLine(problems, destinationReview) {
    if (problems.length === 0) { return destinationReview ? "Choose the page settings to continue." : "Choose the page settings, then Create."; }
    return problems.length === 1 ? "Correct the highlighted setting, listed below."
        : `Correct the ${problems.length} highlighted settings, listed below.`;
}

function formSpec(answers = defaultAnswers(), problems = [], context = {}) {
    const note = (mode) => [problems.map((problem) => problem.message).join("\n"), invitation(context, mode)].filter(Boolean).join("\n\n");
    return {
        title: APP_NAME,
        detail: correctionLine(problems, context.destinationReview),
        fullDetail: note(answers.mode),
        summaryDetails: { combined: note(PDF_MODE.combined), separate: note(PDF_MODE.separate) },
        rows: formRows(answers, new Set(problems.map((problem) => problem.key))),
        buttons: [context.destinationReview ? "Continue" : CREATE_BUTTON, CANCEL_BUTTON]
    };
}

module.exports = { CONTROLS, PAPER_SIZE, BACKGROUND, labelsOf, valueOfLabel, labelOfValue, defaultAnswers, readAnswers, answersFromSettings, readNumber, readColor, CREATE_BUTTON, CANCEL_BUTTON, formSpec };
