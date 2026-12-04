"use strict";
const { progressText } = require("../../core/progress.js");
const { failedRun } = require("../../core/outcomes.js");
const { isUserCanceled } = require("../../core/errors.js");
const { hostError } = require("../cancellation.js");
const { collectInvocation } = require("./input.js");
const { reviewSelection } = require("./settings-review.js");
const { conversionForm } = require("./conversion-form.js");
const { chooseSettings } = require("./settings-form.js");
const { reportNoImages, reportResult } = require("./reporting.js");
const { openPanel } = require("./panel.js");
const { engineSession } = require("./engine-client.js");
const { engineBundle } = require("./engine-source.js");
const { executableChoices } = require("../../core/setup.js");
const { chooseExecutable, executableMemory } = require("./executable-choice.js");

// A Finder item says where it is through url(); a path, or anything else, is its text.
function rawItem(item) {
    try { return String(item.url()); }
    catch { return String(item); }
}

function application() {
    const app = Application.currentApplication();
    app.includeStandardAdditions = true;
    return app;
}

function progressObserver(open = openPanel, locale = new Intl.NumberFormat().resolvedOptions().locale) {
    let panel = null;
    let available = true;
    const state = { total: null, last: null, stopped: false, diagnostics: [] };
    function record(error) {
        const translated = hostError(error);
        if (isUserCanceled(translated)) { state.stopped = true; }
        else { available = false; state.diagnostics.push({ code: "observer-fault", message: String(translated), stack: error?.stack ?? "" }); }
    }
    try { panel = open(); } catch (error) { record(error); }
    function notify(effect) {
        if (!panel || !available) { return; }
        try { effect(panel); } catch (error) { record(error); }
    }
    return {
        diagnostics: state.diagnostics,
        progress(event) {
            if (state.stopped) { return; }
            const { wording, detailText } = progressText(event, undefined, locale);
            const { done, total } = event;
            const prior = state.last;
            if (prior && prior.wording === wording && prior.detailText === detailText && prior.done === done && state.total === total) { return; }
            state.last = { wording, detailText, done };
            if (state.total !== total) { state.total = total; notify((sink) => sink.start(total)); }
            notify((sink) => sink.report(done, wording, detailText));
        },
        stopped() {
            if (!state.stopped && state.last) { notify((sink) => sink.poll()); }
            return state.stopped;
        },
        pause() { state.last = null; notify((sink) => sink.pause()); },
        close() {
            try { panel?.close(); } catch (error) { record(error); }
        }
    };
}

// A run that throws, such as one that found no Node, is a receipt like any other,
// so a missing tool it names can still be chosen.
function runReceipt(run, chosen) {
    try { return run(chosen); }
    catch (caught) { return failedRun(hostError(caught), caught?.outcome); }
}

function withExecutableChoices(ports, app, progress, run) {
    const memory = ports.executableMemory?.();
    const chosen = { ...memory?.recalled };
    for (;;) {
        const receipt = runReceipt(run, chosen);
        const choices = ports.chooseExecutable ? executableChoices(receipt) : [];
        if (choices.length === 0) {
            receipt.diagnostics.push(...(memory?.diagnostics ?? []));
            return receipt;
        }
        progress.pause();
        let updated = false;
        for (const name of choices) {
            const path = ports.chooseExecutable(app, name, receipt);
            if (path !== undefined) {
                chosen[name] = path;
                memory?.remember(name, path);
                updated = true;
            }
        }
        if (!updated) { return null; }
    }
}

function settledOutcome(ports, app, input, progress) {
    try {
        const items = ports.collect(app, input).inputItems.map(rawItem);
        let lastContext = null;
        let previous = null;
        let remember = () => undefined;
        const { locale } = new Intl.NumberFormat().resolvedOptions();
        const editor = ports.conversionForm?.(app, undefined, locale);
        const hooks = {
            progress: progress.progress, stopped: progress.stopped,
            review(context) { progress.pause(); return ports.review(app, { ...context, locale }); },
            acceptSettings(values) { remember(values); },
            destination: editor?.destination,
            preview: editor?.preview,
            settings(context, problems) {
                progress.pause();
                lastContext = context ?? lastContext;
                const values = ports.settings(app, { ...lastContext, locale, diagnostics: progress.diagnostics, destinationReview: Boolean(editor) }, {
                    problems, previous, present: editor && ((bridge, spec) => editor.present(bridge, spec, problems)), onAccept: (save) => { remember = save; }
                });
                previous = values;
                return values;
            }
        };
        return withExecutableChoices(ports, app, progress, (chosen) => ports.runEngine(items, hooks, chosen));
    } catch (caught) {
        const error = hostError(caught);
        return isUserCanceled(error) ? null : failedRun(error, caught?.outcome);
    }
}

function clientOutcome(ports, app, input, progress) {
    try { return settledOutcome(ports, app, input, progress); }
    finally { progress.close(); }
}

const finder = {
    application,
    openProgress: progressObserver,
    collect: collectInvocation,
    review: reviewSelection,
    settings: chooseSettings,
    conversionForm,
    noImages: reportNoImages,
    result: reportResult,
    chooseExecutable, executableMemory,
    runEngine: (items, hooks, chosen) => engineSession(engineBundle, items, hooks, { chosen })
};

function runQuickAction(input, ports = finder) {
    const app = ports.application();
    const progress = ports.openProgress();
    const report = clientOutcome(ports, app, input, progress);
    if (!report) { return undefined; }
    if (report.state === "canceled" && report.documents.length === 0 && report.issues.every(({ code }) => code === "canceled")) { return undefined; }
    report.diagnostics.push(...progress.diagnostics);
    if (report.issues.length === 1 && report.issues[0].code === "no-images") { return ports.noImages(app, report); }
    try { return ports.result(app, report); }
    catch (caught) {
        const error = hostError(caught);
        return isUserCanceled(error) ? undefined : ports.result(app, failedRun(error, report));
    }
}

module.exports = { runQuickAction };
