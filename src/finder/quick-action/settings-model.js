"use strict";
const { EFFECTIVE_SETTINGS, SETTINGS_FIELDS, PDF_MODE, CONDITIONAL_SETTINGS, validateSettings, settingIssue,
    numberSettingFromText } = require("../../core/settings.js");
const { normalizeColor } = require("../../core/color.js");
const { APP_NAME } = require("../../core/product.js");
const { formSummary } = require("../../core/output-description.js");
const { ACTIONS, message, renderDiagnostic } = require("../../core/messages.js");
const { displayPath } = require("../../core/display-path.js");

function controlFor(field, locale) {
    const rule = EFFECTIVE_SETTINGS[field];
    const scale = rule.inputScale ?? 1;
    const rendered = { ...rule, minimum: rule.minimum / scale, maximum: rule.maximum / scale, unit: rule.inputUnit ?? rule.unit };
    const range = rule.kind === "integer" ? message(rendered.unit ? "settingsRangeWithUnit" : "settingsRange", rendered, undefined, locale) : "";
    const hint = rule.inputScale ? message("settingsDecimalHint", { range })
        : rule.formHint ?? (rule.description ? message("settingsRangeWithDescription", rule, undefined, locale) : range);
    const standardPrompt = range ? `${rule.name} (${range}):` : `${rule.name}:`;
    const prompt = rule.inputScale ? message("settingsDecimalPrompt", { subject: rule.name, hint }) : standardPrompt;
    const defaultValue = rule.default ?? rule.fallback;
    return { field, label: `${rule.name}:`, prompt, defaultValue,
        defaultAnswer: String(defaultValue ?? ""), minimum: rendered.minimum, maximum: rendered.maximum, hint,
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
    return SETTINGS_FIELDS.filter((field) => EFFECTIVE_SETTINGS[field].kind === kind)
        .map((key) => ({ key, control: CONTROLS[key] }));
}
const CHOICE_ROWS = rowsFor("choice");
const NUMBER_ROWS = rowsFor("integer");

// Every answer is text, as a form holds it; only the numbers are not already.
function answersFromSettings(settings) {
    return Object.fromEntries(SETTINGS_FIELDS.filter((field) => settings[field] !== undefined).map((field) => {
        const scale = EFFECTIVE_SETTINGS[field].inputScale;
        return [field, String(scale ? settings[field] / scale : settings[field])];
    }));
}

function defaultAnswers() {
    return answersFromSettings(Object.fromEntries(SETTINGS_FIELDS.map((field) => [field, EFFECTIVE_SETTINGS[field].default])));
}

function formRows(answers, invalid, locale) {
    const choices = CHOICE_ROWS.map(({ key, control }) => ({
        key,
        kind: "choice",
        label: control.label,
        value: String(answers[key] ?? control.defaultAnswer),
        invalid: invalid.has(key),
        ...(control.hint ? { hint: control.hint } : {}),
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

    const numbers = NUMBER_ROWS.map(({ key }) => {
        const control = controlFor(key, locale);
        return { key, kind: "number", label: control.label, hint: control.hint, value: String(answers[key] ?? control.defaultAnswer),
            invalid: invalid.has(key), minimum: control.minimum, maximum: control.maximum };
    });

    return [...choices, color, ...numbers];
}



function guiIssue(issue) {
    if (issue.code !== "integer") { return issue; }
    const rule = EFFECTIVE_SETTINGS[issue.field];
    if (!rule.inputScale) { return issue; }
    const { minimum, maximum } = CONTROLS[issue.field];
    const messageParams = { subject: rule.name, minimum, maximum, unit: rule.inputUnit };
    return { ...issue, messageId: "settingsDecimal", messageParams, message: message("settingsDecimal", messageParams) };
}

function readNumber(answer, control) {
    const value = numberSettingFromText(control.field, String(answer).trim());
    const issue = settingIssue(control.field, value);
    if (issue) { throw new Error(renderDiagnostic(guiIssue(issue), displayPath, control.locale)); }
    return value;
}

function readColor(answer) { const issue = settingIssue("background", answer); if (issue) { throw new Error(issue.message); } return normalizeColor(answer); }

function applySettingAvailability(answers, setAvailable) {
    for (const { field, value, requires } of CONDITIONAL_SETTINGS) {
        for (const key of requires) { setAvailable(key, answers[field] === value); }
    }
}

function projectAnswers(answers) {
    const projected = { ...answers };
    applySettingAvailability(answers, (key, available) => {
        if (!available) { delete projected[key]; }
    });
    return projected;
}

function readAnswers(answers) {
    const values = projectAnswers(answers);
    for (const { key } of NUMBER_ROWS) {
        if (CONTROLS[key].defaultValue === undefined && !String(values[key] ?? "").trim()) { delete values[key]; }
        else { values[key] = numberSettingFromText(key, String(values[key]).trim()); }
    }
    const result = validateSettings(values);
    return result.settings ? { settings: result.settings } : {
        problems: result.issues.map((issue) => ({ ...guiIssue(issue), key: issue.field }))
    };
}


const CREATE_BUTTON = ACTIONS.create;
const CANCEL_BUTTON = ACTIONS.cancel;

function invitation(context = {}, mode = PDF_MODE.combined) {
    const folders = context.previews?.[mode].folders ?? [];
    return [formSummary(context, mode, context.locale), folders.length > 0 ? `${message("finderSaveLocations")}\n${folders.map(displayPath).join("\n")}` : ""].filter(Boolean).join("\n\n");
}

// The message line names what to do; the scrollable note lists each problem before the usual note.
function correctionLine(problems, destinationReview) {
    if (problems.length === 0) { return message(destinationReview ? "finderContinuePageSettings" : "finderChoosePageSettings"); }
    return message("finderCorrectSettings", { count: problems.length });
}

function formSpec(answers = defaultAnswers(), problems = [], context = {}) {
    const settingsHelp = message("settingMarginHint", {}, undefined, context.locale);
    const selectionDetails = { combined: invitation(context, PDF_MODE.combined), separate: invitation(context, PDF_MODE.separate) };
    const corrections = problems.map((problem) => renderDiagnostic(problem, displayPath, context.locale)).join("\n");
    const note = (mode) => [corrections, selectionDetails[mode], settingsHelp].filter(Boolean).join("\n\n");
    return {
        title: APP_NAME,
        detail: correctionLine(problems, context.destinationReview),
        fullDetail: note(answers.mode),
        summaryDetails: { combined: note(PDF_MODE.combined), separate: note(PDF_MODE.separate) },
        selectionDetails,
        settingsHelp,
        rows: formRows(answers, new Set(problems.map((problem) => problem.key)), context.locale),
        buttons: [context.destinationReview ? ACTIONS.continue : CREATE_BUTTON, CANCEL_BUTTON]
    };
}

module.exports = { CONTROLS, PAPER_SIZE, BACKGROUND, controlFor, labelsOf, valueOfLabel, labelOfValue, defaultAnswers, readAnswers, answersFromSettings, readNumber, readColor, CREATE_BUTTON, CANCEL_BUTTON, formSpec, applySettingAvailability, projectAnswers };
