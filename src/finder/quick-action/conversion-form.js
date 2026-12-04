"use strict";

const { AUTOMATIC_DESTINATION } = require("../../core/conversion-request.js");
const { isSeparateMode } = require("../../core/settings.js");
const { UserCanceled } = require("../../core/errors.js");
const { issueMessages } = require("../../core/messages.js");
const { settingsModal } = require("./appkit.js");
const { MODAL_UNAVAILABLE } = require("./objc-bridge.js");
const { nativeDestination, chooseDestination, confirmPreview, previewText } = require("./save-destination.js");
const { readAnswers } = require("./settings-model.js");
const { displayPath } = require("../../core/display-path.js");

const FIRST_BUTTON = 1000;
const ACTIONS = ["submit", "cancel", "choose", "automatic"];
const STALE_PREVIEW = "The previous preview is stale. Preview the current draft before creating PDFs.";

function sameDraft(left, right) {
    return JSON.stringify(left) === JSON.stringify(right);
}

function openDraft(bridge, spec, createModal = settingsModal) {
    const modal = createModal(bridge, {
        ...spec, detail: "Choose the settings and destination, then preview.",
        buttons: ["Preview", "Cancel", "Save to…", "Beside Sources"]
    });
    const details = modal.built.details.documentView;
    const primary = modal.alert.buttons.objectAtIndex(0);
    return {
        show(note, label, onEdit, { problems, focusInvalid } = {}) {
            details.string = note;
            primary.title = label;
            modal.showProblems(problems, focusInvalid);
            const opening = modal.answers(false);
            let modeChanged = false;
            let edited = false;
            const response = modal.run((answers) => {
                modeChanged ||= answers.mode !== opening.mode;
                edited ||= !sameDraft(answers, opening);
                const current = onEdit(answers, modeChanged, edited);
                if (bridge.objc.unwrap(primary.title) !== current.label) { primary.title = current.label; }
                if (bridge.objc.unwrap(details.string) !== current.note) { details.string = current.note; }
                modal.showProblems(current.problems);
            });
            if (response === MODAL_UNAVAILABLE) { return null; }
            const action = ACTIONS[response - FIRST_BUTTON] ?? "cancel";
            if (action === "cancel") { throw new UserCanceled(); }
            const answers = modal.answers();
            return { action, primary: bridge.objc.unwrap(primary.title), answers, modeChanged,
                edited: edited || !sameDraft(answers, opening) };
        },
        choose: (settings, draft) => nativeDestination(bridge, isSeparateMode(settings), draft)
    };
}

function displayDraft(destination, review, issues, locale) {
    const path = destination.path ? displayPath(destination.path) : "Beside Sources";
    return [`Destination: ${path}`, review, issues && issueMessages(issues, locale)].filter(Boolean).join("\n\n");
}

function matchesDraft(submitted, settings, destination, changedMode) {
    return !changedMode && sameDraft(submitted, { settings, destination });
}

function draftFeedback({ submitted, destination, note, problems, primary, locale }) {
    return (answers, changedMode, edited) => {
        const current = readAnswers(answers);
        const target = changedMode ? AUTOMATIC_DESTINATION : destination;
        if (submitted && (edited || !matchesDraft(submitted, current.settings, target, changedMode))) {
            return { label: "Preview", note: displayDraft(target, STALE_PREVIEW, current.problems, locale), problems: current.problems };
        }
        const activeProblems = edited ? current.problems : (current.problems ?? problems);
        return { label: primary, note: displayDraft(target, note, activeProblems, locale), problems: activeProblems };
    };
}

function conversionForm(app, open = openDraft, locale = new Intl.NumberFormat().resolvedOptions().locale) {
    let modal = null;
    let destination = AUTOMATIC_DESTINATION;
    let mode = null;
    let pending = null;

    function readDraft(next) {
        const { settings, problems } = readAnswers(next.answers);
        if (!settings) { return { problems }; }

        const earlier = destination;
        const changedMode = next.modeChanged || settings.mode !== mode;
        if (changedMode) { destination = AUTOMATIC_DESTINATION; }
        ({ mode } = settings);

        const chosen = next.action === "choose" ? modal.choose(settings, destination) : undefined;
        if (chosen) { destination = chosen; }
        if (next.action === "automatic") { destination = AUTOMATIC_DESTINATION; }

        const selected = chosen || next.action === "automatic";
        return { changedMode, refresh: selected && !sameDraft(earlier, destination),
            draft: { answers: next.answers, settings, destination, action: next.action } };
    }

    function edit({ review = "", issues, submitted }) {
        let problems = issues;
        let ready = Boolean(submitted && problems?.length === 0);
        let note = review;
        let focusInvalid = true;
        for (;;) {
            const primary = ready ? "Create" : "Preview";
            const feedback = draftFeedback({ submitted, destination, note, problems, primary, locale });
            const next = modal.show(displayDraft(destination, note, problems, locale), primary, feedback, { problems, focusInvalid });
            if (!next) { return null; }

            const { draft, changedMode, refresh, problems: localProblems } = readDraft(next);
            if (draft) {
                const matches = !next.edited && matchesDraft(submitted, draft.settings, destination, changedMode);
                if (draft.action === "submit") { return { ...draft, create: ready && next.primary === "Create" && matches }; }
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
            modal ??= open(bridge, spec);
            const draft = pending ?? edit({ issues });
            pending = null;
            if (!draft) { modal = null; }
            return draft;
        },
        destination(settings) {
            if (!modal) {
                if (mode !== settings.mode) { destination = AUTOMATIC_DESTINATION; }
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
