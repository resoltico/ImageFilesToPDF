"use strict";

const { chooseSettings } = require("../../../src/finder/quick-action/settings-form.js");

const FORM_ANSWERS = { mode: "separate", imageMetadata: "strip", paperSize: "Letter", orientation: "Landscape", marginPercent: "5",
    resolutionLimit: "360", quality: "74", background: "8e79e0" };
const CREATE_RESPONSE = 1000;
const TIMER_DELAY = 0.05;
const DIALOG_LABELS = ["Separate PDFs — one page per image", "Strip image metadata", "US Letter", "Landscape", "5%", "Custom color...", "Fit (allow enlargement)"];

function scriptedDialogs(scenario, observation) {
    const answers = scenario === "corrected" ? ["1018", "360", "74", "8e79e0"] : ["360", "74", "8e79e0"];
    return {
        chooseFromList(choices) {
            const label = DIALOG_LABELS[observation.lists];
            observation.lists += 1;
            if (scenario === "cancel") { return false; }
            if (!choices.includes(label)) { throw new Error(`Expected option ${label} in ${choices.join(", ")}.`); }
            return [label];
        },
        displayDialog(text, options) {
            if (options.buttons.includes("Correct Settings")) {
                observation.fallbackRefusal = text;
                return { buttonReturned: "Correct Settings" };
            }
            if (!Object.hasOwn(options, "defaultAnswer")) {
                if (!options.buttons.includes("Create")) { throw new Error("Expected final Create confirmation."); }
                observation.confirmed += 1;
                return { buttonReturned: "Create" };
            }
            if (answers.length === 0) { throw new Error("Unexpected text prompt."); }
            observation.prompts.push({ text, opening: options.defaultAnswer });
            return { textReturned: answers.shift() };
        }
    };
}

function runWithConfirmation(bridge, observation, collect) {
    const { ns, objc } = bridge;
    const application = ns.NSApplication.sharedApplication;
    const callback = objc.block(["void", ["id"]], () => {
        const window = application.modalWindow;
        if (window && !window.isNil() && window.visible) {
            observation.confirmed += 1;
            application.stopModalWithCode(CREATE_RESPONSE);
        }
    });
    const timer = ns.NSTimer.timerWithTimeIntervalRepeatsBlock(TIMER_DELAY, true, callback);
    ns.NSRunLoop.currentRunLoop.addTimerForMode(timer, ns.NSModalPanelRunLoopMode);
    try { return collect(); }
    finally {
        // eslint-disable-next-line no-unused-expressions -- Native zero-argument selector.
        timer.invalidate;
    }
}

function fixtureSubmission(scenario, exchange, observation, collect) {
    const values = collect();
    if (!scenario.startsWith("retry-") || exchange.problems) { return values; }
    observation.beforeAcceptance = observation.remembered ?? null;
    // Inject a declared setting rejected by the real application validator.
    return { ...values, quality: 101 };
}

function answerSettings(scenario, context, observation, exchange) {
    ObjC.import("AppKit");
    const bridge = { objc: ObjC, ns: $ };
    const app = scriptedDialogs(scenario, observation);
    const retrying = scenario.startsWith("retry-");
    const collect = () => chooseSettings(app, context, {
        ...exchange, bridge,
        present(unused, spec) {
            observation.forms += 1;
            if (retrying && exchange.problems) {
                const quality = spec.rows.find(({ key }) => key === "quality");
                observation.refusal = { value: quality.value, highlighted: quality.invalid, text: spec.fullDetail };
                if (scenario === "retry-cancel") { return { canceled: true }; }
                if (scenario === "retry-fallback") { return null; }
            }
            return retrying || scenario === "form" ? { answers: FORM_ANSWERS } : null;
        },
        openMemory: () => ({
            recall: () => {
                if (retrying) {
                    const { mode, ...settings } = FORM_ANSWERS;
                    return JSON.stringify({ grouping: mode, settings: { ...settings, quality: 42, resolutionLimit: 300 } });
                }
                return scenario === "refused-preferences" ? "{corrupt" : undefined;
            },
            remember(text) {
                const { grouping, settings } = JSON.parse(text);
                observation.remembered = { ...settings, mode: grouping };
                observation.writes = (observation.writes ?? 0) + 1;
            },
            diagnostics: []
        })
    });
    return fixtureSubmission(scenario, exchange, observation, () => runWithConfirmation(bridge, observation, collect));
}

module.exports = { answerSettings };
