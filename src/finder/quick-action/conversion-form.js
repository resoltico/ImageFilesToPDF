"use strict";

const { AUTOMATIC_DESTINATION, DESTINATIONS, besideSources } = require("../../core/conversion-request.js");
const { UserCanceled, isUserCanceled } = require("../../core/errors.js");
const { ACTIONS, message } = require("../../core/messages.js");
const { settingsModal } = require("./appkit.js");
const { MODAL_UNAVAILABLE } = require("./objc-bridge.js");
const { chooseDestination, confirmPreview, formDetails, previewText, previewIssues,
    occupiedDestinationInstruction } = require("./save-destination.js");
const { readAnswers, applySettingAvailability, projectAnswers } = require("./settings-model.js");
const { isSeparateMode } = require("../../core/settings.js");
const { displayPath } = require("../../core/display-path.js");
const { hostError } = require("../cancellation.js");

const FIRST_BUTTON = 1000;
const DESTINATION_RESPONSE = 1002;
const DESTINATION_FIELD = "destination";
const FORM_ACTIONS = ["submit", "cancel", "choose"];
const [FOLDER_FIELD, FILENAME_FIELD] = DESTINATIONS.file.form;
const DEFAULT_FILENAME = "Images.pdf";
const STALE_PREVIEW = message("finderStalePreview");

function sameDraft(left, right) {
    const keys = Object.keys(left);
    return keys.length === Object.keys(right).length && keys.every((key) => Object.hasOwn(right, key) && left[key] === right[key]);
}

function destinationTitle(kind) {
    const labels = { "beside-sources": ACTIONS.besideSources, file: message("finderSelectedPdf"), directory: message("finderSelectedFolder") };
    return message("finderDestinationControl", { destination: labels[kind] });
}

function blockPrimary(problems) {
    return Boolean(problems?.some((issue) => issue.key || issue.field));
}

function chooseDraft(app, bridge, settings, draft) {
    try { return chooseDestination(app, settings, draft, { bridge, inlineFilename: true }); }
    catch (error) {
        const reported = hostError(error);
        if (isUserCanceled(reported)) { return null; }
        throw reported;
    }
}

function openDraft(bridge, spec, app, createModal = settingsModal) {
    const modal = createModal(bridge, {
        ...spec, detail: message("finderChoosePreview"),
        rows: [...spec.rows,
            { key: DESTINATION_FIELD, kind: "action", label: `${message("planDestination")}:`, value: destinationTitle(AUTOMATIC_DESTINATION.kind),
                response: DESTINATION_RESPONSE, hint: message("finderChooseCombinedDestination") },
            { key: FILENAME_FIELD, kind: "text", label: `${message("destinationFilenameLabel")}:`, value: DEFAULT_FILENAME, hint: message("destinationFilenameHint") }],
        buttons: [ACTIONS.preview, ACTIONS.cancel]
    });
    const details = modal.built.details.documentView;
    const primary = modal.alert.buttons.objectAtIndex(0);
    const destinationButton = modal.built.controls[DESTINATION_FIELD];
    const { objc } = bridge;

    function renderDraft({ note, label, problems, destinationKind }, answers) {
        const ready = label === ACTIONS.create;
        const selection = destinationKind === AUTOMATIC_DESTINATION.kind ? spec.selectionDetails[answers.mode] : undefined;
        const text = formDetails(note, selection, spec.settingsHelp, ready);
        const instruction = occupiedDestinationInstruction(problems) ?? message(ready ? "finderReviewCreate" : "finderChoosePreview");
        const destination = destinationTitle(destinationKind);
        applySettingAvailability(answers, modal.setRowVisible);
        modal.setRowVisible(FILENAME_FIELD, destinationKind === "file");
        if (objc.unwrap(details.string) !== text) { details.string = text; }
        if (objc.unwrap(modal.alert.informativeText) !== instruction) { modal.alert.informativeText = instruction; }
        if (objc.unwrap(primary.title) !== label) { primary.title = label; }
        if (objc.unwrap(destinationButton.title) !== destination) { destinationButton.title = destination; }
        const help = message(isSeparateMode(answers) ? "finderChooseSeparateDestination" : "finderChooseCombinedDestination");
        if (objc.unwrap(destinationButton.accessibilityHelp) !== help) { destinationButton.setAccessibilityHelp(help); }
        primary.enabled = !blockPrimary(problems);
    }

    return {
        show(note, label, onEdit, { problems, focusInvalid, destinationKind = AUTOMATIC_DESTINATION.kind } = {}) {
            const opening = modal.answers(false);
            renderDraft({ note, label, problems, destinationKind }, opening);
            modal.showProblems(problems, focusInvalid);
            let modeChanged = false;
            let edited = false;
            const response = modal.run((answers) => {
                if (!modeChanged && answers.mode !== opening.mode) {
                    modal.built.controls[FILENAME_FIELD].stringValue = DEFAULT_FILENAME;
                }
                modeChanged ||= answers.mode !== opening.mode;
                edited ||= !sameDraft(answers, opening);
                const current = onEdit(answers, modeChanged, edited);
                renderDraft(current, answers);
                modal.showProblems(current.problems);
            });
            if (response === MODAL_UNAVAILABLE) { return null; }
            const action = FORM_ACTIONS[response - FIRST_BUTTON] ?? "cancel";
            if (action === "cancel") { throw new UserCanceled(); }
            const answers = modal.answers();
            if (!modeChanged && answers.mode !== opening.mode) {
                modal.built.controls[FILENAME_FIELD].stringValue = DEFAULT_FILENAME;
                answers[FILENAME_FIELD] = DEFAULT_FILENAME;
                modeChanged = true;
            }
            return { action, primary: bridge.objc.unwrap(primary.title), answers, modeChanged,
                edited: edited || !sameDraft(answers, opening) };
        },
        choose: (settings, draft) => chooseDraft(app, bridge, settings, draft)
    };
}

function displayDraft(destination, review, issues, locale) {
    const folder = destination[FOLDER_FIELD] ?? destination.path;
    const path = folder ? displayPath(folder) : ACTIONS.besideSources;
    const body = [message("finderCurrentDestination", { destination: path }), review];
    const detail = previewIssues(issues, locale);
    if (occupiedDestinationInstruction(issues)) { body.unshift(detail); }
    else { body.push(detail); }
    return body.filter(Boolean).join("\n\n");
}

function namedDestination(destination, answers) {
    return destination.kind === "file" && Object.hasOwn(answers, FILENAME_FIELD)
        ? { ...destination, [FILENAME_FIELD]: answers[FILENAME_FIELD] } : destination;
}

function formAnswers(answers) {
    const settings = { ...answers };
    delete settings[FILENAME_FIELD];
    return settings;
}

function matchesDraft(submitted, settings, destination, changedMode) {
    return !changedMode && Boolean(submitted && settings) && sameDraft(submitted.settings, settings) && sameDraft(submitted.destination, destination);
}

function draftFeedback({ submitted, destination, note, problems, primary, locale }) {
    return (answers, changedMode, edited) => {
        const current = readAnswers(formAnswers(answers));
        const target = changedMode ? besideSources(answers.mode) : namedDestination(destination, answers);
        if (submitted && (edited || !matchesDraft(submitted, current.settings, target, changedMode))) {
            return { label: ACTIONS.preview, note: displayDraft(target, STALE_PREVIEW, current.problems, locale), problems: current.problems, destinationKind: target.kind };
        }
        const activeProblems = edited ? current.problems : (current.problems ?? problems);
        return { label: primary, note: displayDraft(target, note, activeProblems, locale), problems: activeProblems, destinationKind: target.kind };
    };
}

function conversionForm(app, open = openDraft, locale = new Intl.NumberFormat().resolvedOptions().locale) {
    let modal = null;
    let destination = AUTOMATIC_DESTINATION;
    let mode = null;
    let pending = null;

    function readDraft(next) {
        const answers = formAnswers(next.answers);
        const earlier = destination;
        const changedMode = next.modeChanged || answers.mode !== mode;
        if (changedMode) { destination = besideSources(answers.mode); }
        ({ mode } = answers);

        const chosen = next.action === "choose" ? modal.choose({ mode }, destination) : undefined;
        if (chosen) { destination = chosen; }
        destination = namedDestination(destination, next.answers);

        const { settings, problems } = readAnswers(answers);
        if (!settings) { return { problems }; }
        return { changedMode, refresh: chosen && !sameDraft(earlier, destination),
            draft: { answers: projectAnswers(answers), settings, destination, action: next.action } };
    }

    function edit({ review = "", issues, submitted }) {
        let problems = issues;
        let ready = Boolean(submitted && problems?.length === 0);
        let note = review;
        let focusInvalid = true;
        for (;;) {
            const primary = ready ? ACTIONS.create : ACTIONS.preview;
            const feedback = draftFeedback({ submitted, destination, note, problems, primary, locale });
            const next = modal.show(displayDraft(destination, note, problems, locale), primary, feedback, { problems, focusInvalid,
                destinationKind: destination.kind });
            if (!next) { return null; }

            const { draft, changedMode, refresh, problems: localProblems } = readDraft(next);
            if (draft) {
                const matches = !next.edited && matchesDraft(submitted, draft.settings, destination, changedMode);
                if (draft.action === "submit") { return { ...draft, create: ready && next.primary === ACTIONS.create && matches }; }
                if (refresh) { return { ...draft, create: false }; }
                ready &&= matches;
                if (!matches) { problems = undefined; }
            } else {
                problems = localProblems;
                ready = false;
            }
            focusInvalid = !draft && next.action === "submit";
            if (!ready) { note = ""; }
        }
    }

    return {
        present(bridge, spec, issues) {
            modal ??= open(bridge, spec, app);
            const draft = pending ?? edit({ issues });
            pending = null;
            if (!draft) { modal = null; }
            return draft;
        },
        destination(settings) {
            if (!modal) {
                if (mode !== settings.mode) { destination = besideSources(settings.mode); }
                ({ mode } = settings);
                destination = chooseDestination(app, settings, destination);
            }
            return destination;
        },
        preview(plan, issues, selection, diagnostics) {
            if (!modal) { return confirmPreview(app, plan, issues, { selection, diagnostics, locale }); }
            const submitted = { settings: plan.settings, destination };
            const draft = edit({ review: previewText(plan, selection, diagnostics, locale), issues, submitted });
            if (!draft) { throw new UserCanceled(); }
            if (draft.create) { return true; }
            pending = draft;
            return false;
        }
    };
}

module.exports = { conversionForm };
