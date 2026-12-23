"use strict";

const { REFUSAL_CODES } = require("../core/refusal-codes.js");
const { TOOL_CHECK_CAUSES, SETUP_DIRECTORY_FAILURES } = require("../core/setup.js");
const { FAILURES } = require("../core/filesystem-failure.js");
const { SETTINGS_SCHEMA } = require("../core/settings.js");
const { DESTINATIONS } = require("../core/conversion-request.js");
const { SKIP_CODES, DUPLICATE_KIND } = require("../core/selection-policy.js");
const { RUN_OUTCOME, DOCUMENT_OUTCOME, DOCUMENT_OUTPUT } = require("../core/outcomes.js");
const { TARGET_OCCUPANCY, CLAIM_HINTS, targetKindFor } = require("../core/plan-diagnostics.js");

const REQUEST_VERSION = 3;
const REQUEST_CONTRACT = "image-files-to-pdf/request/destination";
const RESULT_VERSION = 4;
const RESULT_CONTRACT = "image-files-to-pdf/result/page-settings";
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
const properties = (fields) => ({ type: "object", properties: fields });
const has = (...fields) => ({ type: "object", required: fields });
const kindIs = (kind) => properties({ kind: value(kind) });
const when = (condition, constraints) => ({ if: condition, then: constraints });
const timestamp = { type: "string", pattern: "^[0-9]{8}_[0-9]{6}$" };

const destinationFor = (filePath) => ({ oneOf: Object.entries(DESTINATIONS).map(([kind, rule]) => {
    if (!rule.modes) { return record({ kind: value(kind), path: kind === "file" ? filePath : path }); }
    return {
        ...record({ kind: value(kind), mode: { enum: rule.modes }, timestamp }, ["kind", "mode"]),
        ...when(has("timestamp"), properties({ mode: value(rule.timestampMode) }))
    };
}) });

const request = {
    $schema: DIALECT, title: `Image Files to PDF request v${REQUEST_VERSION}`,
    ...record({
        schemaVersion: value(REQUEST_VERSION), contract: value(REQUEST_CONTRACT), inputs: { ...array(path), minItems: 1 },
        destination: destinationFor(requestFilePath), settings: record(settings("^\\s*#?[a-fA-F0-9]{6}\\s*$"), []), order: { enum: ["given", "natural"] },
        recursive: boolean, allowPartial: boolean
    }, ["schemaVersion", "contract", "inputs", "destination"])
};

const filesystemParams = (reasons) => properties({ params: properties({ filesystem: { enum: Object.keys(reasons) } }) });
const issue = {
    ...record({
        code: text, stage: text, params: properties({ cause: { enum: Object.keys(TOOL_CHECK_CAUSES) } }), message: text,
        field: text, source: text, diagnostic: {}
    }, ["code", "stage", "params", "message"]),
    ...when(properties({ code: value("setup-directory") }), filesystemParams(SETUP_DIRECTORY_FAILURES)),
    else: filesystemParams(FAILURES)
};
const refusal = record({ code: { enum: REFUSAL_CODES }, stage: text, path: text, name: text, reason: text, diagnostic: {} },
    ["code", "stage", "path", "name", "reason"]);
const diagnostics = array({ type: "object" });
const confirmedStates = Object.keys(DOCUMENT_OUTPUT);

// Destination-specific constraints fix the required target kind.
const target = record({ kind: {}, path });
const planTarget = record({
    ...target.properties, occupancy: { enum: Object.values(TARGET_OCCUPANCY) }, claimHint: { enum: CLAIM_HINTS }
}, ["kind", "path", "occupancy"]);

const document = {
    ...record({
        state: { enum: Object.values(DOCUMENT_OUTCOME) },
        sources: nonempty(path), target, pages: count, embeddedSourceMetadata: count, issues: array(ref("issue")),
        output: path, recovery: path, fatal: boolean, diagnostics
    }, ["state", "sources", "target", "pages", "embeddedSourceMetadata", "issues"]),
    allOf: [
        ...Object.entries(DOCUMENT_OUTPUT).map(([state, field]) => ({
            if: properties({ state: value(state) }), then: has(field), else: { not: has(field) }
        })),
        {
            ...when(properties({ state: { enum: confirmedStates } }), properties({ pages: { ...count, minimum: 1 } })),
            else: properties({ embeddedSourceMetadata: value(0) })
        }
    ]
};

const effectiveSettings = record(settings("^#[A-F0-9]{6}$"));
const targetsMatchDestination = Object.keys(DESTINATIONS).map((kind) =>
    when(properties({ destination: kindIs(kind) }),
        properties({ documents: array(properties({ target: kindIs(targetKindFor(kind)) })) })));
const plan = {
    ...record({
        settings: effectiveSettings, destination: destinationFor(path),
        documents: array(record({ sources: nonempty(path), target: planTarget }))
    }),
    allOf: targetsMatchDestination
};

const envelope = {
    schemaVersion: value(RESULT_VERSION), contract: value(RESULT_CONTRACT), toolVersion: { ...text, minLength: 1 }, state: { enum: Object.values(RUN_OUTCOME) },
    duplicates: array(record({ path, admitted: path, kind: { enum: Object.values(DUPLICATE_KIND) } })), skipped: array(record({ path, code: { enum: SKIP_CODES } })),
    rejected: array(ref("refusal")), issues: array(ref("issue")), diagnostics
};
const empty = { type: "array", maxItems: 0 };
const complete = (fields) => when(properties({ state: value(RUN_OUTCOME.complete) }), properties({ issues: empty, rejected: empty, ...fields }));
const planResult = {
    ...record({ ...envelope, operation: value("plan"), plan: { anyOf: [ref("plan"), value(null)] } }),
    ...complete({ plan: properties({ documents: { type: "array", minItems: 1 } }) })
};
const conversionDetails = { destination: destinationFor(path), settings: effectiveSettings };
const convertFields = {
    ...envelope, operation: value("convert"), destination: {}, settings: {}, documents: array(ref("document"))
};
const beforeExecution = {
    ...properties({ destination: value(null), settings: value(null), documents: empty }),
    not: has("elapsedMs")
};
const convertResult = {
    ...record({ ...convertFields, elapsedMs: { ...count, description: "Monotonic milliseconds of conversion work, from start to receipt, excluding time spent waiting for the user." } }, Object.keys(convertFields)),
    anyOf: [properties(conversionDetails), beforeExecution],
    allOf: [
        complete({ documents: nonempty(properties({ state: value(DOCUMENT_OUTCOME.saved), issues: empty })) }),
        ...targetsMatchDestination
    ]
};

const result = {
    $schema: DIALECT, title: `Image Files to PDF result v${RESULT_VERSION}`, $defs: { issue, refusal, document, plan },
    oneOf: [planResult, convertResult, record({ ...envelope, operation: value(null), state: value(RUN_OUTCOME.invalidRequest), issues: nonempty(ref("issue")) })]
};

function schemaText(name) {
    return `${JSON.stringify(name === "request" ? request : result)}\n`;
}

module.exports = { REQUEST_VERSION, REQUEST_CONTRACT, RESULT_VERSION, RESULT_CONTRACT, schemaText };
