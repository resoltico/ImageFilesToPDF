"use strict";
const { message } = require("./messages.js");
const { supportsNode } = require("./runtime.js");
const { SKIP_CODES, DUPLICATE_KIND } = require("./selection-policy.js");
const { RUN_OUTCOME } = require("./outcomes.js");
const { PDF_MODE, validateSettings } = require("./settings.js");
const { isPhase } = require("./progress.js");
const { TOOL_NAMES } = require("./executable-search.js");

const text = (value) => typeof value === "string";
const count = (value) => Number.isSafeInteger(value) && value >= 0;
const record = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
const strings = (value) => Array.isArray(value) && value.every(text);
const anything = () => true;
const records = (value) => Array.isArray(value) && value.every(record);
const boolean = (value) => typeof value === "boolean";
const state = (value) => Object.values(RUN_OUTCOME).includes(value);

function fields(value, { required = {}, optional = {} }) {
    return record(value) && Object.keys(value).every((name) => Object.hasOwn(required, name) || Object.hasOwn(optional, name)) &&
        Object.entries(required).every(([name, validate]) => Object.hasOwn(value, name) && validate(value[name])) &&
        Object.entries(optional).every(([name, validate]) => !Object.hasOwn(value, name) || validate(value[name]));
}

const issue = (value) => fields(value, {
    required: { code: text, stage: text, params: record, message: text },
    optional: { source: text, field: text, diagnostic: anything }
});
const issues = (value) => Array.isArray(value) && value.every(issue);
const refusal = (value) => fields(value, {
    required: { code: text, stage: text, path: text, name: text, reason: text },
    optional: { diagnostic: anything }
});
const refusals = (value) => Array.isArray(value) && value.every(refusal);

const DOCUMENT_STATES = new Set(["saved", "recovered", "failed", "canceled", "not-started"]);

function document(value) {
    return fields(value, {
        required: { state: (kind) => DOCUMENT_STATES.has(kind), sources: strings, pages: count, issues },
        optional: { output: text, recovery: text, intended: text, fatal: boolean, diagnostics: records }
    }) && Object.hasOwn(value, "output") === (value.state === "saved") &&
        Object.hasOwn(value, "recovery") === (value.state === "recovered");
}

const documents = (value) => Array.isArray(value) && value.every(document);
const preview = (value) => fields(value, { required: { documents: count, pages: count, folders: strings } });
const previews = (value) => fields(value, { required: Object.fromEntries(Object.values(PDF_MODE).map((mode) => [mode, preview])) });
const selection = {
    rejected: refusals,
    duplicates: (value) => Array.isArray(value) && value.every((entry) => fields(entry, { required: { path: text, admitted: text, kind: (kind) => Object.values(DUPLICATE_KIND).includes(kind) } })),
    skipped: (value) => Array.isArray(value) && value.every((entry) => fields(entry, { required: { path: text, code: (code) => SKIP_CODES.includes(code) } }))
};
const context = (value) => fields(value, {
    required: { count, selectedFolders: count, previews, ...selection },
    optional: { diagnostics: records }
});
function effectiveSettings(value) {
    const { settings } = validateSettings(value);
    return Boolean(settings && value.background === settings.background);
}
const receipt = (value) => fields(value, {
    required: { state, documents, ...selection, issues, diagnostics: records,
        settings: (settings) => settings === null || effectiveSettings(settings) },
    optional: { elapsedMs: count, reviewed: boolean }
}) && (value.settings !== null || (value.state !== RUN_OUTCOME.complete &&
    value.documents.every(({ state: kind }) => kind !== "saved" && kind !== "recovered")));

function progressDetail(value) {
    return fields(value, { required: { done: count, total: count } }) ||
        fields(value, { required: { index: count, total: count, name: text } });
}

function destination(value) {
    return value?.kind === "beside-sources" ? fields(value, { required: { kind: text } })
        : fields(value, { required: { kind: (kind) => ["file", "directory"].includes(kind), path: text } });
}

const plan = (description) => fields(description, {
    required: { settings: effectiveSettings, destination,
        documents: (value) => Array.isArray(value) && value.every((entry) => fields(entry, { required: { sources: strings, intended: text } })),
        provisionalNames: boolean }
});

const MESSAGES = {
    client: {
        start: { required: { inputItems: strings, toolPaths: (value) => fields(value, {
            optional: Object.fromEntries(TOOL_NAMES.map((name) => [name, text]))
        }) } }, continue: {}, cancel: {}, settings: { required: { values: record }, optional: { destination } }, create: {}, "change-destination": {}, stop: {}
    },
    engine: {
        hello: { required: { version: text, runtime: text, identity: text } },
        progress: { required: { done: count, total: count, images: count, phase: isPhase }, optional: { detail: progressDetail } },
        review: { required: { context } }, "settings-needed": { required: { context } },
        "settings-invalid": { required: { issues } },
        preview: { required: { plan, issues }, optional: { diagnostics: issues } },
        "settings-accepted": { required: { values: (value) => Boolean(validateSettings(value).settings) } },
        outcome: { required: { receipt } }
    }
};

function validateMessage(sender, candidate) {
    if (!record(candidate) || !text(candidate.type) || !Object.hasOwn(MESSAGES, sender) || !Object.hasOwn(MESSAGES[sender], candidate.type)) {
        throw new Error(message("engineMessageTypeInvalid"));
    }
    const { type, ...payload } = candidate;
    if (!fields(payload, MESSAGES[sender][type])) { throw new Error(message("engineMessageFieldsInvalid")); }
    return candidate;
}

function encodeMessage(sender, event) {
    const declared = validateMessage(sender, event);
    return `${JSON.stringify(declared, (key, value) => key === "stack" ? undefined : value)}\n`;
}

function parsedLine(line) {
    try { return JSON.parse(line); }
    catch { throw new Error(message("engineMessageNotJson")); }
}

function decodeMessage(sender, line) {
    return validateMessage(sender, parsedLine(line));
}

function requireHello(event, version, identity) {
    if (event?.type !== "hello" || event.version !== version || event.identity !== identity || !supportsNode(event.runtime)) { throw new Error(message("engineVersionMismatch")); }
}

module.exports = { encodeMessage, decodeMessage, requireHello };
