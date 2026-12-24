"use strict";

const { pageSettings } = require("../../core/conversion-request.js");
const { PDF_MODE, validatePageSettings } = require("../../core/settings.js");

const { PREFERENCES_DOMAIN: DOMAIN } = require("../../core/data-locations.js");
const KEY = "lastSettings.v5";
const OLD_KEYS = ["lastSettings.v4", "lastSettings.v3", "lastSettings.v2", "lastSettings.v1"];

function encode(settings) {
    return JSON.stringify({ grouping: settings.mode, settings: pageSettings(settings) });
}

function decodePreference(text) {
    if (text === undefined) { return { state: "absent" }; }
    try {
        const { settings, grouping, ...extra } = JSON.parse(text);
        const pages = validatePageSettings(settings).settings;
        if (Object.keys(extra).length > 0 || !pages || !Object.values(PDF_MODE).includes(grouping)) { return { state: "refused" }; }
        return { state: "valid", settings: { ...pages, mode: grouping } };
    } catch {
        return { state: "refused" };
    }
}

function recallSettings(memory) {
    const text = memory.recall();
    const old = text === undefined && OLD_KEYS.some((key) => memory.recall(key) !== undefined);
    if (memory.state === "unavailable" || memory.diagnostics?.some(({ code }) => code === "preferences-read")) {
        return { state: "unreadable" };
    }
    return old ? { state: "older" } : decodePreference(text);
}

function present(value) {
    if (!value) {
        return false;
    }

    return typeof value.isNil !== "function" || !value.isNil();
}

function memoryOn(objc, ns, suite) {
    const diagnostics = [];
    return {
        state: "available", diagnostics,
        recall(key = KEY) {
            try {
                const held = suite.objectForKey(ns(key));

                return present(held) ? objc.unwrap(held) : undefined;
            } catch (error) {
                diagnostics.push({ code: "preferences-read", message: String(error) });
                return undefined;
            }
        },

        // Best effort, and deliberately silent: a preference that would not
        // stick is not a failure of the conversion, and the completion
        // dialog is about the documents.
        remember(text, key = KEY) {
            try {
                suite.setObjectForKey(ns(text), ns(key));
                if (key === KEY) {
                    for (const obsolete of OLD_KEYS) { suite.removeObjectForKey(ns(obsolete)); }
                }
            } catch (error) {
                diagnostics.push({ code: "preferences-write", message: String(error) });
            }
        }
    };
}

const FORGETFUL = Object.freeze({
    recall: () => undefined,
    remember: () => undefined
});

function createMemory(objc, ns, domain = DOMAIN) {
    if (!objc || !ns) {
        return { ...FORGETFUL, state: "unavailable", diagnostics: [] };
    }

    try {
        objc.import("Foundation");

        const suite = ns.NSUserDefaults.alloc.initWithSuiteName(ns(domain));

        return present(suite) ? memoryOn(objc, ns, suite) : { ...FORGETFUL, state: "unavailable", diagnostics: [] };
    } catch (error) {
        return { ...FORGETFUL, state: "unavailable", diagnostics: [{ code: "preferences-unavailable", message: String(error) }] };
    }
}

module.exports = { encode, recallSettings, createMemory };
