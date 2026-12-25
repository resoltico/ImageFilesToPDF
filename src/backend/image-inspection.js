"use strict";
const { message } = require("../core/messages.js");
const { isUserCanceled, diagnosticText, commandOf } = require("../core/errors.js");
const { failureIssues, hasFatalIssue } = require("../core/outcomes.js");
const { rasterFormat } = require("../core/raster-signatures.js");
const { REQUIRED_FIELDS, OPTIONAL_FIELDS, readMetadata, readMetadataBatch, rawMetadata, finishMetadata,
    optionalFields, optionalValue, scalarValues, fieldAbsent, headerFailureCode } = require("./metadata.js");
const { buildHeaderArgv, buildFieldsArgv, headerGroups, SOURCE_HEADER_OPTIONS } = require("./headers.js");

function expectedHeaderFailure(caught) {
    const error = caught;
    const issues = failureIssues(error);
    if (isUserCanceled(error) || error?.diagnostic?.settlement === "uncertain" || hasFatalIssue(issues)) { throw error; }
    return { error, issue: issues[0] };
}

function failedInspection(caught) {
    const { error, issue } = expectedHeaderFailure(caught);
    if (issue.code === "native-timeout") { return { problem: issue.code, diagnostic: error.diagnostic }; }
    const detail = diagnosticText(error);
    const command = commandOf(error);
    const diagnostic = { ...issue.diagnostic, message: detail, ...(command ? { command } : {}) };
    if (["changed", "missing", "unreadable", "unexaminable", "in-use"].includes(issue.code)) { return { problem: issue.code, diagnostic }; }
    const code = error.evidence === "damaged-source" || issue.code === "damaged" ? "damaged" : headerFailureCode(detail);
    return { problem: code, diagnostic };
}

function structuralRefusal(proof) {
    if (proof.kind === "malformed") {
        return { problem: "damaged", diagnostic: { message: message("pictureStructureUnverified") } };
    }
    if (proof.kind === "budget") { return { problem: proof.code }; }
    if (proof.kind === "ambiguous") { return { problem: "unsupported-content" }; }
    if (proof.kind === "unsupported-jpeg-coding") { return { problem: "unsupported-jpeg-coding" }; }
    if (["multiple", "sequence"].includes(proof.kind)) { return { problem: "multiple-images", pages: proof.count }; }
    return null;
}

async function structuralFacts(sources, path, prefix) {
    const format = rasterFormat(prefix);
    if (format === null) { return { problem: "unsupported-content" }; }
    const proof = format === "PNG" ? await sources.pngPictures(path) : await sources.pictures(path, { format, beforeHeader: true });
    return structuralRefusal(proof) ?? { format, proof };
}

function structureFailure(error) {
    const refused = failedInspection(error);
    return refused.problem === "unknown" ? { ...refused, problem: "unexaminable" } : refused;
}

async function inspectStructure(sources, path, readPrefix) {
    try { return await structuralFacts(sources, path, await readPrefix()); }
    catch (error) { return structureFailure(error); }
}

async function qualifiedFacts(sources, path, facts, structure) {
    if (facts.problem) { return facts; }
    if (facts.format !== structure.format) { return { ...facts, problem: "unsupported-content" }; }
    try {
        const proof = structure.proof.kind === "header-required" ? await sources.pictures(path, facts) : structure.proof;
        const refusal = structuralRefusal(proof);
        if (refusal) { return { ...facts, ...refusal }; }
        if (facts.gainMap && proof.kind !== "auxiliary") { return { ...facts, problem: "unsupported-content" }; }
        if (facts.format !== "PNG" && facts.pages !== undefined && facts.pages !== proof.count) { return { ...facts, problem: "unsupported-content" }; }
        const { frame, primaryEnd, adobeTransform, jpegMetadata, pngCicp, pngIcc, pngSrgb, tiffAlpha, heifColor } = proof;
        // SOF and vipsheader both report stored axes; placement uses oriented axes.
        const pdfJpeg = proof.jpegYcbcr && frame.width === facts.width && frame.height === facts.height && frame.channels === facts.bands;
        const jpeg = pdfJpeg ? { pdfJpeg: true } : {};
        return { ...finishMetadata(facts), pages: proof.count, ...jpeg,
            ...Object.fromEntries(Object.entries({ primaryEnd, adobeTransform, jpegMetadata, pngCicp, pngIcc, pngSrgb, tiffAlpha, heifColor })
                .filter(([, value]) => value !== undefined)) };
    } catch (error) { return { ...facts, ...failedInspection(error) }; }
}

async function optionalField(app, tool, path, field) {
    try { return await app.run(buildFieldsArgv(tool, [field], [path]), message("operationCheckingOptionalMetadata"), SOURCE_HEADER_OPTIONS); }
    catch (error) {
        expectedHeaderFailure(error);
        if (fieldAbsent(diagnosticText(error), field)) { return undefined; }
        throw error;
    }
}

async function scalarFacts(app, tool, path) {
    const request = async (argv, count) => scalarValues(await app.run(argv, message("operationCheckingMetadata"), SOURCE_HEADER_OPTIONS), count);
    const argv = buildFieldsArgv(tool, REQUIRED_FIELDS, [path]);
    const values = [];
    if (app.fits(argv)) {
        values.push(...await request(argv, REQUIRED_FIELDS.length));
    } else {
        for (const field of REQUIRED_FIELDS) { values.push(...await request(buildFieldsArgv(tool, [field], [path]), 1)); }
    }
    const fields = Object.fromEntries(REQUIRED_FIELDS.map((field, index) => [field, values[index]]));
    let facts = rawMetadata(fields);
    for (const field of optionalFields(facts)) {
        const value = await optionalField(app, tool, path, field);
        facts = optionalValue(facts, field, value);
    }
    return facts;
}

async function parsedHeader(app, tool, path) {
    try {
        const text = await app.run(buildHeaderArgv(tool, [path]), message("operationCheckingHeader"), SOURCE_HEADER_OPTIONS);
        return readMetadata(text, path);
    } catch (error) {
        if (expectedHeaderFailure(error).issue.code === "native-timeout") { throw error; }
        return null;
    }
}

/** Optional fields in a printable dump may be forged by multiline comments. */
async function confirmedOne(app, tool, path, parsed) {
    if (!parsed) { return scalarFacts(app, tool, path); }
    let { raw } = parsed;
    for (const field of parsed.optional) {
        raw = optionalValue(raw, field, await optionalField(app, tool, path, field));
    }
    return raw;
}

async function readOne(app, tools, sources, { path, prefix }) {
    const structure = await inspectStructure(sources, path, prefix);
    if (structure.problem) { return structure; }
    try {
        const reportedPath = app.toolPath(path);
        const parsed = await parsedHeader(app, tools.vipsheader, reportedPath);
        return qualifiedFacts(sources, path, await confirmedOne(app, tools.vipsheader, reportedPath, parsed), structure);
    } catch (error) {
        const failure = failedInspection(error);
        try { await prefix(); }
        catch (observed) { return structureFailure(observed); }
        return failure;
    }
}

async function confirmBatch(app, tool, paths, parsed) {
    const raw = parsed.map((entry) => entry.raw);
    for (const field of OPTIONAL_FIELDS) {
        const indices = parsed.flatMap((entry, index) => entry.optional.includes(field) ? [index] : []);
        if (indices.length > 0) {
            const text = await app.run(buildFieldsArgv(tool, [field], indices.map((index) => paths[index])), message("operationCheckingOptionalMetadata"), SOURCE_HEADER_OPTIONS);
            const values = scalarValues(text, indices.length);
            indices.forEach((index, position) => { raw[index] = optionalValue(raw[index], field, values[position]); });
        }
    }
    return raw;
}

async function inspectBatch(app, tools, sources, entries) {
    const facts = [];
    const admitted = [];
    for (const [index, { source, file }] of entries.entries()) {
        const structure = await inspectStructure(sources, source.path, () => source.prefix ?? sources.prefix(source.path, file));
        if (structure.problem) { facts[index] = structure; }
        else {
            admitted.push({ index, structure });
        }
    }
    if (admitted.length === 0) { return facts; }
    const paths = admitted.map(({ index }) => app.toolPath(entries[index].source.path));
    const text = await app.run(buildHeaderArgv(tools.vipsheader, paths), message("operationCheckingHeaders"), SOURCE_HEADER_OPTIONS);
    const parsed = paths.length === 1 ? [readMetadata(text, paths[0])] : readMetadataBatch(text, paths);
    const confirmed = await confirmBatch(app, tools.vipsheader, paths, parsed);
    for (const [index, image] of confirmed.entries()) {
        const { index: source, structure } = admitted[index];
        facts[source] = await qualifiedFacts(sources, entries[source].source.path, image, structure);
    }
    return facts;
}

function batchesFor(app, tools, candidates) {
    const groups = headerGroups(tools.vipsheader, candidates.map((entry) => app.toolPath(entry.source.path)), app.fits);
    let offset = 0;
    return groups.map((paths) => {
        const batch = candidates.slice(offset, offset + paths.length);
        offset += paths.length;
        return batch;
    });
}

function imageInspection(app, tools) {
    // A read of owned work holds the same settlement guard as a write: cleanup
    // must not unlink a capture while an unacknowledged child may still use it.
    const owned = { ...app, run: (argv, label, options) => app.run(argv, label, { ...options, readOnly: false }) };
    return {
        batches: (candidates) => batchesFor(app, tools, candidates),
        inspectBatch: (sources, entries, captured) => inspectBatch(captured ? owned : app, tools, sources, entries),
        inspectOne: (sources, entry, captured) => readOne(captured ? owned : app, tools, sources, entry)
    };
}
module.exports = { imageInspection };
