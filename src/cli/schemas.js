"use strict";

const { REFUSAL_CODES } = require("../core/refusal-codes.js");
const { TOOL_CHECK_CAUSES, SETUP_DIRECTORY_FAILURES } = require("../core/setup.js");
const { FAILURES } = require("../core/filesystem-failure.js");
const { SETTINGS_SCHEMA, CUSTOM_DIMENSIONS, CONDITIONAL_SETTINGS } = require("../core/settings.js");
const { DESTINATIONS } = require("../core/conversion-request.js");
const { SKIP_CODES, DUPLICATE_KIND } = require("../core/selection-policy.js");
const { RUN_OUTCOME, DOCUMENT_OUTCOME, DOCUMENT_OUTPUT } = require("../core/outcomes.js");
const { TARGET_OCCUPANCY, CLAIM_HINTS, targetKindFor } = require("../core/plan-diagnostics.js");

const REQUEST_VERSION = 3;
const REQUEST_CONTRACT = "image-files-to-pdf/request/page-layout";
const RESULT_VERSION = 4;
const RESULT_CONTRACT = "image-files-to-pdf/result/page-evidence";
const SETTINGS_VERSION = 1;
const DOCTOR_VERSION = 1;
const DIALECT = "https://json-schema.org/draft/2020-12/schema";
const text = { type: "string" };
const path = { ...text, minLength: 1 };
const boolean = { type: "boolean" };
const number = { type: "number" };
const nullable = (schema) => ({ anyOf: [schema, { const: null }] });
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
const completeSettings = CONDITIONAL_SETTINGS.map(({ field, value: selection, requires }) => ({
    ...when({ ...has(field), properties: { [field]: value(selection) } }, has(...requires)),
    else: { not: { anyOf: requires.map((key) => has(key)) } }
}));
const requiredSettings = Object.keys(SETTINGS_SCHEMA).filter((key) => Object.hasOwn(SETTINGS_SCHEMA[key], "default"));
const [customWidth, customHeight] = CUSTOM_DIMENSIONS;
const settingsLayer = {
    ...record(settings("^\\s*#?[a-fA-F0-9]{6}\\s*$"), []),
    dependentRequired: { [customWidth]: [customHeight], [customHeight]: [customWidth] }
};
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
        destination: destinationFor(requestFilePath), settings: { ...settingsLayer, allOf: completeSettings }, order: { enum: ["given", "natural"] },
        recursive: boolean, allowPartial: boolean
    }, ["schemaVersion", "contract", "inputs", "destination"])
};
const settingsFile = {
    $schema: DIALECT, title: `Image Files to PDF settings v${SETTINGS_VERSION}`,
    ...record({ schemaVersion: value(SETTINGS_VERSION), settings: settingsLayer })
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
const heifSignal = {
    oneOf: [
        record({ kind: { enum: ["icc", "unrecognized"] } }),
        record({ kind: value("nclx"), primaries: count, transfer: count, matrix: count, fullRange: boolean })
    ]
};
const heifContainer = record({ state: { enum: ["unexamined", "declared", "absent"] }, primary: count, signals: array(heifSignal) }, ["state"]);
const metadataDisposition = { enum: ["absent", "removed", "byte-equal", "unknown"] };
const pageFacts = record({
    sourceIndex: count, placement: record({ pageWidth: number, pageHeight: number, width: number, height: number, left: number, bottom: number }),
    width: count, height: count, depth: count, colorSpace: { enum: ["DeviceGray", "DeviceRGB", "ICCBased-sRGB", "ICCBased-gray-sRGB"] },
    effectivePpi: record({ horizontal: number, vertical: number }), rasterBudgetLimited: boolean,
    samplingBounds: record({ width: count, height: count }),
    oneSampleFloor: record({ horizontal: boolean, vertical: boolean }),
    treatment: nullable(record({ embedding: { enum: ["re-encoded", "unchanged-primary-jpeg"] },
        interpretation: text, colorOperation: nullable(text), format: text, decoderLayout: text, decoderSampleFormat: text,
        iccReportedByDecoder: nullable(boolean), pngSignal: nullable(text), quality: count,
        metadata: record({ exif: metadataDisposition, xmp: metadataDisposition, comment: metadataDisposition,
            iptc: value("unknown"), gps: value("unknown") }),
        crop: record({ left: count, top: count, width: count, height: count }),
        heifContainer, heifCodecSignal: value("unexamined"), heifDecoder: nullable(record({
            "cicp-colour-primaries": text, "cicp-transfer-characteristics": text, "cicp-matrix-coefficients": text,
            "cicp-full-range-flag": text, "heif-primary": text
        }, []))
    }, ["embedding", "interpretation", "colorOperation", "format", "decoderLayout", "decoderSampleFormat", "iccReportedByDecoder", "pngSignal", "metadata"]))
});

const document = {
    ...record({
        state: { enum: Object.values(DOCUMENT_OUTCOME) },
        sources: nonempty(path), target, pages: count, embeddedSourceMetadata: count, issues: array(ref("issue")),
        output: path, recovery: path, fatal: boolean, diagnostics, pageFacts: array(pageFacts)
    }, ["state", "sources", "target", "pages", "embeddedSourceMetadata", "issues"]),
    allOf: [
        ...Object.entries(DOCUMENT_OUTPUT).map(([state, field]) => ({
            if: properties({ state: value(state) }), then: has(field), else: { not: has(field) }
        })),
        {
            ...when(properties({ state: { enum: confirmedStates } }), properties({ pages: { ...count, minimum: 1 } })),
            else: { ...properties({ embeddedSourceMetadata: value(0) }), not: has("pageFacts") }
        }
    ]
};

const effectiveSettings = { ...record(settings("^#[A-F0-9]{6}$"), requiredSettings), allOf: completeSettings };
const targetsMatchDestination = Object.keys(DESTINATIONS).map((kind) =>
    when(properties({ destination: kindIs(kind) }),
        properties({ documents: array(properties({ target: kindIs(targetKindFor(kind)) })) })));
const plan = {
    ...record({
        settings: effectiveSettings, destination: destinationFor(path),
        documents: array(record({ sources: nonempty(path), target: planTarget })), rasterBudgetLimitedPages: count
    }, ["settings", "destination", "documents"]),
    allOf: targetsMatchDestination
};

const envelope = {
    schemaVersion: value(RESULT_VERSION), contract: value(RESULT_CONTRACT), toolVersion: { ...text, minLength: 1 }, state: { enum: Object.values(RUN_OUTCOME) },
    duplicates: array(record({ path, admitted: path, kind: { enum: Object.values(DUPLICATE_KIND) } })), skipped: array(record({ path, code: { enum: SKIP_CODES } })),
    rejected: array(ref("refusal")), issues: array(ref("issue")), diagnostics,
    provenance: record({ build: text, node: text, tools: array(record({ name: { enum: ["vips", "vipsheader"] },
        origin: { enum: ["discovery", "override", "finder"] }, version: { anyOf: [text, value(null)] },
        status: { enum: ["passed", "failed", "unconfirmed"] } })) })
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
const doctor = {
    $schema: DIALECT, title: `Image Files to PDF doctor v${DOCTOR_VERSION}`,
    ...record({ schemaVersion: value(DOCTOR_VERSION), scope: { enum: ["inspection", "conversion"] }, healthy: boolean,
        checks: nonempty(record({ id: text, status: { enum: ["passed", "failed", "unconfirmed"] }, remedy: text,
            cause: text, origin: text, version: nullable(text), path, scratchRetained: boolean }, ["id", "status", "remedy"])) }),
    ...when(properties({ checks: array(properties({ status: value("passed") })) }), properties({ healthy: value(true) })),
    else: properties({ healthy: value(false) })
};

function schemaText(name) {
    return `${JSON.stringify({ request, result, settings: settingsFile, doctor }[name])}\n`;
}

module.exports = { REQUEST_VERSION, REQUEST_CONTRACT, RESULT_VERSION, RESULT_CONTRACT, SETTINGS_VERSION, DOCTOR_VERSION, schemaText };
