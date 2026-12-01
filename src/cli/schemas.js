"use strict";

const { SETTINGS_SCHEMA } = require("../core/settings.js");
const { CLI_DEFAULT_SETTINGS, DESTINATION_MODES, TIMESTAMP_DESTINATION } = require("../core/conversion-request.js");
const { RUN_OUTCOME } = require("../core/outcomes.js");

const REQUEST_VERSION = 1;
const RESULT_VERSION = 1;
const DIALECT = "https://json-schema.org/draft/2020-12/schema";
const text = { type: "string" };
const path = { ...text, minLength: 1 };
const boolean = { type: "boolean" };
const count = { type: "integer", minimum: 0 };
const array = (items) => ({ type: "array", items });
const nonempty = (items) => ({ ...array(items), minItems: 1 });
const ref = (name) => ({ $ref: `#/$defs/${name}` });
const value = (constant) => ({ const: constant });
const record = (properties, required = Object.keys(properties)) => ({ type: "object", additionalProperties: false, required, properties });

const settings = Object.fromEntries(Object.entries(SETTINGS_SCHEMA).map(([name, rule]) => {
    if (rule.kind === "integer") { return [name, { type: "integer", minimum: rule.minimum, maximum: rule.maximum }]; }
    return [name, rule.kind === "choice" ? { enum: rule.choices.map((choice) => choice.value) }
        : { type: "string", pattern: "^\\s*#?[a-fA-F0-9]{6}\\s*$" }];
}));
const destination = { oneOf: [
    record({ kind: value("file"), path }),
    record({ kind: value("directory"), path }),
    record({ kind: value("beside-sources") })
] };

const properties = (fields) => ({ type: "object", properties: fields });
const has = (...fields) => ({ type: "object", required: fields });
const kindIs = (kind) => properties({ kind: value(kind) });
const when = (condition, constraints) => ({ if: condition, then: constraints });

function requireMode(mode) {
    const matches = properties({ mode: value(mode) });
    return mode === CLI_DEFAULT_SETTINGS.mode
        ? properties({ settings: matches })
        : { ...properties({ settings: { ...matches, required: ["mode"] } }), required: ["settings"] };
}

const placementRules = Object.entries(DESTINATION_MODES).map(([kind, mode]) => when(
    properties({ destination: kindIs(kind) }), requireMode(mode)));
placementRules.push(when(has("timestamp"), {
    allOf: [properties({ destination: kindIs(TIMESTAMP_DESTINATION.kind) }), requireMode(TIMESTAMP_DESTINATION.mode)]
}));

const request = {
    $schema: DIALECT, title: "Image Files to PDF request v1",
    ...record({
        schemaVersion: value(REQUEST_VERSION), inputs: { ...array(path), minItems: 1 },
        destination, settings: record(settings, []), order: { enum: ["given", "natural"] },
        recursive: boolean, allowPartial: boolean, timestamp: { type: "string", pattern: "^[0-9]{8}_[0-9]{6}$" }
    }, ["schemaVersion", "inputs", "destination"]),
    allOf: placementRules
};

const issue = record({
    code: text, stage: text, params: { type: "object" }, message: text,
    field: text, source: text, diagnostic: {}
}, ["code", "stage", "params", "message"]);
const refusal = record({ code: text, stage: text, path: text, name: text, reason: text, diagnostic: {} },
    ["code", "stage", "path", "name", "reason"]);
const diagnostics = array({ type: "object" });

const document = {
    ...record({
        state: { enum: ["saved", "recovered", "failed", "canceled", "not-started"] },
        sources: nonempty(path), intended: path, pages: count, issues: array(ref("issue")),
        output: path, recovery: path, fatal: boolean, diagnostics
    }, ["state", "sources", "intended", "pages", "issues"]),
    allOf: [
        { if: { properties: { state: value("saved") } }, then: { required: ["output"] }, else: { not: { required: ["output"] } } },
        { if: { properties: { state: value("recovered") } }, then: { required: ["recovery"] }, else: { not: { required: ["recovery"] } } },
        when(properties({ state: { enum: ["saved", "recovered"] } }), properties({ pages: { ...count, minimum: 1 } }))
    ]
};

const plan = record({
    settings: record(settings), destination, provisionalNames: boolean,
    documents: array(record({ sources: nonempty(path), intended: path })),
    duplicates: array(record({ path, admitted: path })), skipped: array(path), rejected: array(ref("refusal"))
});

const envelope = {
    schemaVersion: value(RESULT_VERSION), state: { enum: Object.values(RUN_OUTCOME) },
    issues: array(ref("issue")), diagnostics
};
const empty = { type: "array", maxItems: 0 };
const complete = (fields) => when(properties({ state: value(RUN_OUTCOME.complete) }), properties({ issues: empty, ...fields }));
const planResult = {
    ...record({ ...envelope, operation: value("plan"), plan: { anyOf: [ref("plan"), value(null)] } }),
    ...complete({ plan: properties({ documents: { type: "array", minItems: 1 }, rejected: empty }) })
};
const convertResult = {
    ...record({ ...envelope, operation: value("convert"), rejected: array(ref("refusal")), documents: array(ref("document")),
        elapsedMs: count }, ["schemaVersion", "state", "issues", "diagnostics", "operation", "rejected", "documents"]),
    ...complete({ rejected: empty, documents: nonempty(properties({ state: value("saved"), issues: empty })) })
};

const result = {
    $schema: DIALECT, title: "Image Files to PDF result v1", $defs: { issue, refusal, document, plan },
    oneOf: [planResult, convertResult]
};

function schemaText(name) {
    return `${JSON.stringify(name === "request" ? request : result)}\n`;
}

module.exports = { REQUEST_VERSION, RESULT_VERSION, schemaText };
