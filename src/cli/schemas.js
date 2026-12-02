"use strict";

const { SETTINGS_SCHEMA } = require("../core/settings.js");
const { CLI_DEFAULT_SETTINGS, DESTINATION_MODES, TIMESTAMP_DESTINATION } = require("../core/conversion-request.js");
const { SKIP_CODES, DUPLICATE_KIND } = require("../core/selection-policy.js");
const { RUN_OUTCOME } = require("../core/outcomes.js");

const REQUEST_VERSION = 1;
const RESULT_VERSION = 2;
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

const settings = (colorPattern) => Object.fromEntries(Object.entries(SETTINGS_SCHEMA).map(([name, rule]) => {
    if (rule.kind === "integer") { return [name, { type: "integer", minimum: rule.minimum, maximum: rule.maximum }]; }
    return [name, rule.kind === "choice" ? { enum: rule.choices.map((choice) => choice.value) }
        : { type: "string", pattern: colorPattern }];
}));
// A backslash can be a POSIX basename byte. Only '/' is unconditionally a separator.
const requestFilePath = { ...path, anyOf: [
    { pattern: "^[fF][iI][lL][eE]://" },
    { pattern: "(?:^|/)[^/]+[.][pP][dD][fF](?![\\s\\S])" }
] };
const destinationFor = (filePath) => ({ oneOf: [
    record({ kind: value("file"), path: filePath }),
    record({ kind: value("directory"), path }),
    record({ kind: value("beside-sources") })
] });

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
        destination: destinationFor(requestFilePath), settings: record(settings("^\\s*#?[a-fA-F0-9]{6}\\s*$"), []), order: { enum: ["given", "natural"] },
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

const effectiveSettings = record(settings("^#[A-F0-9]{6}$"));
const plan = record({
    settings: effectiveSettings, destination: destinationFor(path), provisionalNames: boolean,
    documents: array(record({ sources: nonempty(path), intended: path }))
});

const envelope = {
    schemaVersion: value(RESULT_VERSION), toolVersion: { ...text, minLength: 1 }, state: { enum: Object.values(RUN_OUTCOME) },
    duplicates: array(record({ path, admitted: path, kind: { enum: Object.values(DUPLICATE_KIND) } })), skipped: array(record({ path, code: { enum: SKIP_CODES } })),
    rejected: array(ref("refusal")), issues: array(ref("issue")), diagnostics
};
const empty = { type: "array", maxItems: 0 };
const complete = (fields) => when(properties({ state: value(RUN_OUTCOME.complete) }), properties({ issues: empty, rejected: empty, ...fields }));
const planResult = {
    ...record({ ...envelope, operation: value("plan"), plan: { anyOf: [ref("plan"), value(null)] } }),
    ...complete({ plan: properties({ documents: { type: "array", minItems: 1 } }) })
};
const convertFields = {
    ...envelope, operation: value("convert"), settings: { anyOf: [effectiveSettings, value(null)] }, documents: array(ref("document"))
};
const convertResult = {
    ...record({ ...convertFields, elapsedMs: count }, Object.keys(convertFields)),
    allOf: [
        complete({ settings: effectiveSettings, documents: nonempty(properties({ state: value("saved"), issues: empty })) }),
        when(properties({ documents: { type: "array", contains: properties({ state: { enum: ["saved", "recovered"] } }) } }),
            properties({ settings: effectiveSettings }))
    ]
};

const result = {
    $schema: DIALECT, title: `Image Files to PDF result v${RESULT_VERSION}`, $defs: { issue, refusal, document, plan },
    oneOf: [planResult, convertResult]
};

function schemaText(name) {
    return `${JSON.stringify(name === "request" ? request : result)}\n`;
}

module.exports = { REQUEST_VERSION, RESULT_VERSION, schemaText };
