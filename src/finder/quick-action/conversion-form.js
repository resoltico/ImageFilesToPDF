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

function openDraft(bridge, spec, createModal = settingsModal) {
    const modal = createModal(bridge, {
        ...spec, detail: "Choose the settings and destination, then preview.",
        buttons: ["Preview", "Cancel", "Save to…", "Beside Sources"]
    });
    const details = modal.built.details.documentView;
    const primary = modal.alert.buttons.objectAtIndex(0);
    return {
        show(note, label, onEdit) {
            details.string = note;
            primary.title = label;
            const openingMode = modal.answers().mode;
            let modeChanged = false;
            const response = modal.run((answers) => {
                modeChanged ||= answers.mode !== openingMode;
                const current = onEdit(answers, modeChanged);
                if (bridge.objc.unwrap(primary.title) !== current.label) { primary.title = current.label; }
                if (bridge.objc.unwrap(details.string) !== current.note) { details.string = current.note; }
            });
            if (response === MODAL_UNAVAILABLE) { return null; }
            const action = ACTIONS[response - FIRST_BUTTON] ?? "cancel";
            if (action === "cancel") { throw new UserCanceled(); }
            return { action, primary: bridge.objc.unwrap(primary.title), answers: modal.answers(),
                modeChanged };
        },
        choose: (settings, draft) => nativeDestination(bridge, isSeparateMode(settings), draft)
    };
}

function displayDraft(destination, review, issues) {
    const path = destination.path ? displayPath(destination.path) : "Beside Sources";
    return [`Destination: ${path}`, review, issues && issueMessages(issues)].filter(Boolean).join("\n\n");
}

function sameDraft(left, right) {
    return JSON.stringify(left) === JSON.stringify(right);
}

function matchesDraft(submitted, settings, destination, changedMode) {
    return !changedMode && sameDraft(submitted, { settings, destination });
}

function draftFeedback({ submitted, destination, note, problems, primary }) {
    return (answers, changedMode) => {
        const current = readAnswers(answers);
        const target = changedMode ? AUTOMATIC_DESTINATION : destination;
        if (submitted && !matchesDraft(submitted, current.settings, target, changedMode)) {
            return { label: "Preview", note: displayDraft(target, STALE_PREVIEW, current.problems) };
        }
        return { label: primary, note: displayDraft(target, note, problems) };
    };
}

function conversionForm(app, open = openDraft) {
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
        for (;;) {
            const primary = ready ? "Create" : "Preview";
            const feedback = draftFeedback({ submitted, destination, note, problems, primary });
            const next = modal.show(displayDraft(destination, note, problems), primary, feedback);
            if (!next) { return null; }

            const result = readDraft(next);
            const { draft, changedMode, refresh } = result;
            if (draft) {
                const matches = matchesDraft(submitted, draft.settings, destination, changedMode);
                if (draft.action === "submit") {
                    const create = ready && next.primary === "Create" && matches;
                    return { ...draft, create };
                }
                if (refresh) { return { ...draft, create: false }; }
                ready &&= matches;
            } else {
                ({ problems } = result);
                ready = false;
            }
            if (!ready) { note = ""; }
        }
    }

    return {
        present(bridge, spec, issues) {
            if (pending) {
                const earlier = pending;
                pending = null;
                return earlier;
            }
            modal ??= open(bridge, spec);
            const draft = edit({ issues });
            if (!draft) { modal = null; }
            return draft;
        },
        destination(settings) {
            return modal ? destination : chooseDestination(app, settings, destination);
        },
        preview(plan, issues, selection, diagnostics) {
            if (!modal) { return confirmPreview(app, plan, issues, { selection, diagnostics }); }
            const submitted = { settings: plan.settings, destination };
            const draft = edit({ review: previewText(plan, selection, diagnostics), issues, submitted });
            if (!draft) { throw new UserCanceled(); }
            if (draft.create) { return true; }
            pending = draft;
            return false;
        }
    };
}

module.exports = { conversionForm };
