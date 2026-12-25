"use strict";
const { message } = require("../core/messages.js");
const { supportsNode } = require("../core/runtime.js");
const { SKIP_CODES, DUPLICATE_KIND } = require("../core/selection-policy.js");
const { RUN_OUTCOME, DOCUMENT_OUTCOME, DOCUMENT_OUTPUT, runOutcome } = require("../core/outcomes.js");
const { PDF_MODE, validateSettings } = require("../core/settings.js");
const { validDestination } = require("../core/conversion-request.js");
const { isPhase } = require("../core/progress.js");
const { TOOL_NAMES } = require("../core/executable-search.js");
const { REFUSAL_CODES } = require("../core/refusal-codes.js");
const { TOOL_CHECK_CAUSES } = require("../core/setup.js");
const { FAILURES } = require("../core/filesystem-failure.js");
const { TARGET_KIND, TARGET_OCCUPANCY, CLAIM_HINTS, targetKindFor } = require("../core/plan-diagnostics.js");

const PROTOCOL_FAILURE_STATUS = 1;

const text = (value) => typeof value === "string";
const path = (value) => text(value) && value.length > 0;
const location = (value) => path(value) && /^(?:\/|[A-Za-z]:\/)/u.test(value) && !value.includes("\0");
const count = (value) => Number.isSafeInteger(value) && value >= 0;
const positive = (value) => count(value) && value > 0;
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

const issueParams = (value) => record(value) &&
    (!Object.hasOwn(value, "filesystem") || Object.keys(FAILURES).includes(value.filesystem)) &&
    (!Object.hasOwn(value, "cause") || Object.keys(TOOL_CHECK_CAUSES).includes(value.cause));
const issue = (value) => fields(value, {
    required: { code: text, stage: text, params: issueParams, message: text },
    optional: { source: text, field: text, diagnostic: anything, messageId: text, messageParams: record }
});
const issues = (value) => Array.isArray(value) && value.every(issue);
const refusal = (value) => fields(value, {
    required: { code: (code) => REFUSAL_CODES.includes(code), stage: text, path: text, name: text, reason: text },
    optional: { diagnostic: anything, messageId: text, messageParams: record }
});
const refusals = (value) => Array.isArray(value) && value.every(refusal);

const DOCUMENT_STATES = new Set(Object.values(DOCUMENT_OUTCOME));
const TARGET_KINDS = new Set(Object.values(TARGET_KIND));
const targetKind = (kind) => TARGET_KINDS.has(kind);
const documentTarget = (value) => fields(value, { required: { kind: targetKind, path } });
const paths = (value) => Array.isArray(value) && value.length > 0 && value.every(path);

function document(value) {
    return fields(value, {
        required: { state: (kind) => DOCUMENT_STATES.has(kind), sources: paths, target: documentTarget, pages: count, embeddedSourceMetadata: count, issues },
        optional: { output: location, recovery: location, fatal: boolean, diagnostics: records }
    }) && Object.values(DOCUMENT_OUTPUT).every((field) => Object.hasOwn(value, field) === (DOCUMENT_OUTPUT[value.state] === field)) &&
        (Object.hasOwn(DOCUMENT_OUTPUT, value.state)
            ? positive(value.pages) && value.embeddedSourceMetadata <= value.pages : value.embeddedSourceMetadata === 0);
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
const receiptSettings = (settings) => settings === null || effectiveSettings(settings);
const receiptFacts = { state, settings: receiptSettings };
const receiptOptions = { elapsedMs: count, reviewed: boolean, destination: (value) => validDestination(value) };
const outcomeCollections = { ...selection, issues, diagnostics: records };
const outcomeDetail = { sources: paths, issues, diagnostics: records };

function receipt(value) {
    if (!fields(value, {
        required: { ...receiptFacts, documents, ...outcomeCollections },
        optional: receiptOptions
    })) { return false; }
    if (value.state === RUN_OUTCOME.complete) {
        return value.settings !== null && runOutcome(value.documents, value.rejected, value.issues).state === RUN_OUTCOME.complete;
    }
    return value.settings !== null || value.documents.every((entry) => !Object.hasOwn(DOCUMENT_OUTPUT, entry.state));
}

function outcomeEntry(value) {
    if (!fields(value, { required: { field: text, value: anything }, optional: { index: count } })) { return false; }
    const collection = Object.hasOwn(value, "index") ? outcomeDetail : outcomeCollections;
    return Object.hasOwn(collection, value.field) && collection[value.field]([value.value]);
}

function progressDetail(value) {
    return fields(value, { required: { done: count, total: count } }) ||
        fields(value, { required: { index: count, total: count, name: text } });
}

const target = (value) => fields(value, { required: { path,
    kind: targetKind,
    occupancy: (occupancy) => Object.values(TARGET_OCCUPANCY).includes(occupancy)
}, optional: { claimHint: (hint) => CLAIM_HINTS.includes(hint) } });
const plan = (description) => fields(description, {
    required: { settings: effectiveSettings, destination: (value) => validDestination(value),
        documents: (value) => Array.isArray(value) && value.every((entry) => fields(entry, { required: { sources: paths, target } })) },
    optional: { rasterBudgetLimitedPages: positive }
}) && description.documents.every((entry) => entry.target.kind === targetKindFor(description.destination.kind) &&
    (entry.target.kind !== TARGET_KIND.file || entry.target.path === description.destination.path));

const OUTCOME_PACKETS = Object.freeze({
    "outcome-start": { required: { ...receiptFacts, count }, optional: receiptOptions },
    "outcome-document": { required: { document, sources: positive } },
    "outcome-entry": { required: { entry: outcomeEntry } },
    "outcome-end": { required: { diagnosticsOmitted: boolean } }
});
const MESSAGES = {
    client: {
        start: { required: { inputItems: strings, toolPaths: (value) => fields(value, {
            optional: Object.fromEntries(TOOL_NAMES.map((name) => [name, text]))
        }) } }, continue: {}, cancel: {}, settings: { required: { values: (value) => record(value) && !Object.hasOwn(value, "mode"), destination: (value) => validDestination(value, true) } },
        create: { required: { previewId: positive } }, revise: { required: { previewId: positive } }, stop: {}
    },
    engine: {
        hello: { required: { version: text, runtime: text, identity: text } },
        progress: { required: { done: count, total: count, images: count, phase: isPhase }, optional: { detail: progressDetail } },
        review: { required: { context } }, "settings-needed": { required: { context } },
        "settings-invalid": { required: { issues: (value) => issues(value) && value.length > 0 } },
        "settings-revision": {},
        preview: { required: { previewId: positive, plan, issues }, optional: { diagnostics: issues } },
        "settings-accepted": { required: { values: effectiveSettings } },
        outcome: { required: { receipt } },
        ...OUTCOME_PACKETS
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

module.exports = { PROTOCOL_FAILURE_STATUS, encodeMessage, decodeMessage, requireHello, validateMessage,
    isOutcomePacket: (type) => Object.hasOwn(OUTCOME_PACKETS, type) };
