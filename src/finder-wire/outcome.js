"use strict";

const { message } = require("../core/messages.js");
const { DOCUMENT_OUTPUT, RUN_OUTCOME } = require("../core/outcomes.js");
const { engineFrameReader, frameError } = require("./frames.js");
const { decodeMessage, validateMessage, isOutcomePacket } = require("./protocol.js");

const DIAGNOSTIC_UNITS = 262144;
const DIAGNOSTIC_DEPTH = 32;
const REPORT_FIELDS = ["rejected", "duplicates", "skipped", "issues", "diagnostics"];
const DIAGNOSTIC_LIMIT = new RangeError();
function diagnosticBudget() {
    let remaining = DIAGNOSTIC_UNITS;
    let omitted = false;
    function reserve(units) {
        remaining -= units;
        if (remaining < 0) { throw DIAGNOSTIC_LIMIT; }
    }
    function inspect(value) {
        const available = remaining;
        const depth = new WeakMap();
        try {
            const encoded = JSON.stringify(value, function measure(key, entry) {
                if (key === "stack") { return undefined; }
                if (entry && typeof entry === "object") {
                    // eslint-disable-next-line no-invalid-this -- JSON.stringify binds the property holder.
                    const level = (depth.get(this) ?? 0) + 1;
                    if (level > DIAGNOSTIC_DEPTH) { throw DIAGNOSTIC_LIMIT; }
                    depth.set(entry, level);
                }
                // Charge before stringify copies a large string or walks another property.
                reserve(key.length + (typeof entry === "string" ? entry.length : 1));
                return entry;
            });
            return JSON.parse(encoded);
        } catch {
            remaining = available;
            omitted = true;
            return undefined;
        }
    }
    return {
        get omitted() { return omitted; },
        shape(field, value) {
            if (field === "diagnostics") { return inspect(value); }
            if (!Object.hasOwn(value, "diagnostic")) { return value; }
            const { diagnostic, ...rest } = value;
            const detail = inspect(diagnostic);
            return detail === undefined ? rest : { ...rest, diagnostic: detail };
        }
    };
}

function* entries(values, field, budget, position = {}) {
    for (const value of values) {
        const detail = budget.shape(field, value);
        if (detail !== undefined) { yield { type: "outcome-entry", entry: { ...position, field, value: detail } }; }
    }
}

function header({ state, settings, destination, elapsedMs, reviewed }) {
    return { state, settings, ...(destination ? { destination } : {}), ...(elapsedMs === undefined ? {} : { elapsedMs }), ...(reviewed === undefined ? {} : { reviewed }) };
}

function* outcomeDetails(receipt) {
    const { documents } = receipt;
    const budget = diagnosticBudget();
    for (const original of documents) {
        const document = { ...original, sources: [original.sources[0]], issues: [] };
        if (original.diagnostics) { document.diagnostics = []; }
        yield { type: "outcome-document", document, sources: original.sources.length };
    }
    for (const [index, document] of documents.entries()) {
        const position = { index };
        for (let source = 1; source < document.sources.length; source += 1) {
            yield { type: "outcome-entry", entry: { index, field: "sources", value: document.sources[source] } };
        }
        yield* entries(document.issues, "issues", budget, position);
        yield* entries(document.diagnostics ?? [], "diagnostics", budget, position);
    }
    for (const field of REPORT_FIELDS) { yield* entries(receipt[field], field, budget); }
    yield { type: "outcome-end", diagnosticsOmitted: budget.omitted };
}

/** Send the header and confirmed paths before source tails and diagnostic details. */
function outcomePackets(event) {
    const { receipt } = validateMessage("engine", event);
    const first = { type: "outcome-start", count: receipt.documents.length, ...header(receipt) };
    return { first, remaining: outcomeDetails(receipt) };
}

const wrongOrder = () => frameError("engineMessageOrder");

function details(receipt, sources, { field, index, value }, budget) {
    const detail = budget.shape(field, value);
    if (index === undefined) { if (detail !== undefined) { receipt[field].push(detail); } return; }
    const list = receipt.documents[index]?.[field];
    if (!list || (field === "sources" && list.length >= sources[index])) { throw wrongOrder(); }
    if (detail !== undefined) { list.push(detail); }
}

function limitedDetails(receipt, omitted) {
    if (!omitted) { return receipt; }
    const notice = { code: "finder-diagnostics-omitted", message: message("engineDiagnosticsOmitted") };
    return { ...receipt, diagnostics: [...receipt.diagnostics, notice] };
}

function outcomeReader() {
    let expected = 0, receipt = null;
    let budget = null;
    const sources = [];
    return {
        get active() { return receipt !== null; },
        partial() {
            if (!receipt) { return undefined; }
            const documents = receipt.documents.filter((entry) => Object.hasOwn(DOCUMENT_OUTPUT, entry.state));
            return { ...limitedDetails(receipt, budget.omitted), state: RUN_OUTCOME.incomplete, documents };
        },
        accept(event) {
            if (event.type === "outcome-start" && !receipt) {
                expected = event.count;
                budget = diagnosticBudget();
                receipt = { ...header(event), documents: [], ...Object.fromEntries(REPORT_FIELDS.map((field) => [field, []])) };
                return null;
            }
            if (!receipt) { throw wrongOrder(); }
            if (event.type === "outcome-document" && receipt.documents.length < expected) {
                const { document } = event;
                if (document.sources.length !== 1 || document.issues.length || document.diagnostics?.length ||
                    (receipt.settings === null && Object.hasOwn(DOCUMENT_OUTPUT, document.state))) { throw wrongOrder(); }
                receipt.documents.push(document);
                sources.push(event.sources);
                return null;
            }
            if (receipt.documents.length !== expected) { throw wrongOrder(); }
            if (event.type === "outcome-entry") { details(receipt, sources, event.entry, budget); return null; }
            if (event.type !== "outcome-end" || receipt.documents.some((entry, index) => entry.sources.length !== sources[index])) {
                throw wrongOrder();
            }
            const outcome = validateMessage("engine", { type: "outcome",
                receipt: limitedDetails(receipt, budget.omitted || event.diagnosticsOmitted) });
            receipt = null;
            sources.length = 0;
            return outcome;
        }
    };
}

function engineEventReader() {
    const frames = engineFrameReader();
    const outcome = outcomeReader();
    return {
        get incomplete() { return frames.incomplete || outcome.active; },
        get ending() { return outcome.active; },
        partial: outcome.partial,
        accept(line) {
            const payload = frames.accept(line);
            if (payload === null) { return null; }
            const event = decodeMessage("engine", payload);
            if (isOutcomePacket(event.type)) { return outcome.accept(event); }
            if (outcome.active || event.type === "outcome") { throw wrongOrder(); }
            return event;
        }
    };
}

module.exports = { outcomePackets, engineEventReader };
