"use strict";
const { message } = require("../core/messages.js");
const { isUserCanceled, diagnosticText, commandOf } = require("../core/errors.js");
const { failureIssues, hasFatalIssue } = require("../core/outcomes.js");
const { hasRasterSignature } = require("../core/raster-signatures.js");
const { REQUIRED_FIELDS, OPTIONAL_FIELDS, readMetadata, readMetadataBatch, rawMetadata, finishMetadata,
    optionalValue, scalarValues, fieldAbsent, headerFailureCode } = require("./metadata.js");
const { buildHeaderArgv, buildFieldArgv, headerGroups, SOURCE_HEADER_OPTIONS } = require("./headers.js");

function expectedHeaderFailure(caught) {
    const error = caught;
    const issues = failureIssues(error);
    if (isUserCanceled(error) || hasFatalIssue(issues)) { throw error; }
    return { error, issue: issues[0] };
}

function failedInspection(caught) {
    const { error, issue } = expectedHeaderFailure(caught);
    if (issue.code === "native-timeout") { return { problem: issue.code, diagnostic: error.diagnostic }; }
    const code = headerFailureCode(diagnosticText(error));
    return { problem: issue.code === "damaged" || error.evidence === "damaged-source" || code === "not-an-image" ? "damaged" : code,
        diagnostic: { ...issue.diagnostic, message: diagnosticText(error), command: commandOf(error) } };
}

async function qualifiedFacts(sources, path, facts) {
    if (facts.problem) { return facts; }
    try {
        const proof = facts.format === "PNG" ? await sources.pngPictures(path) : await sources.pictures(path, facts);
        if (proof.kind === "malformed") { return { ...facts, problem: "damaged", diagnostic: { message: message("pictureStructureUnverified") } }; }
        if (proof.kind === "budget") { return { ...facts, problem: proof.code }; }
        if (proof.kind === "ambiguous") { return { ...facts, problem: "unsupported-content" }; }
        if (["multiple", "sequence"].includes(proof.kind)) { return { ...facts, problem: "multiple-images", pages: proof.count }; }
        if (facts.format !== "PNG" && facts.pages !== undefined && facts.pages !== proof.count) { return { ...facts, problem: "unsupported-content" }; }
        const { frame } = proof;
        const pdfJpeg = frame && frame.width === facts.width && frame.height === facts.height && frame.channels === facts.bands;
        const jpeg = pdfJpeg ? { pdfJpeg: true } : {};
        return { ...facts, pages: proof.count, ...jpeg, ...(proof.primaryEnd === undefined ? {} : { primaryEnd: proof.primaryEnd }) };
    } catch (error) { return { ...facts, ...failedInspection(error) }; }
}

async function optionalField(app, tool, path, field) {
    try { return await app.run(buildFieldArgv(tool, field, [path]), message("operationCheckingOptionalMetadata"), SOURCE_HEADER_OPTIONS); }
    catch (error) {
        expectedHeaderFailure(error);
        if (fieldAbsent(diagnosticText(error), field)) { return undefined; }
        throw error;
    }
}

async function scalarFacts(app, tool, path) {
    const fields = {};
    for (const field of REQUIRED_FIELDS) {
        fields[field] = (await app.run(buildFieldArgv(tool, field, [path]), message("operationCheckingMetadata"), SOURCE_HEADER_OPTIONS)).trim();
    }
    for (const field of OPTIONAL_FIELDS) {
        const value = await optionalField(app, tool, path, field);
        if (value !== undefined) { fields[field] = value; }
    }
    return finishMetadata(rawMetadata(fields));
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
    return finishMetadata(raw);
}

async function readOne(app, tools, sources, { path, prefix }) {
    try {
        if (!hasRasterSignature(await prefix())) { return { problem: "unsupported-content" }; }
        const reportedPath = app.toolPath(path);
        const parsed = await parsedHeader(app, tools.vipsheader, reportedPath);
        return qualifiedFacts(sources, path, await confirmedOne(app, tools.vipsheader, reportedPath, parsed));
    } catch (error) { return failedInspection(error); }
}

async function confirmBatch(app, tool, paths, parsed) {
    const raw = parsed.map((entry) => entry.raw);
    for (const field of OPTIONAL_FIELDS) {
        const indices = parsed.flatMap((entry, index) => entry.optional.includes(field) ? [index] : []);
        if (indices.length > 0) {
            const text = await app.run(buildFieldArgv(tool, field, indices.map((index) => paths[index])), message("operationCheckingOptionalMetadata"), SOURCE_HEADER_OPTIONS);
            const values = scalarValues(text, indices.length);
            indices.forEach((index, position) => { raw[index] = optionalValue(raw[index], field, values[position]); });
        }
    }
    return raw.map(finishMetadata);
}

async function inspectBatch(app, tools, sources, entries) {
    const facts = new Array(entries.length);
    const admitted = [];
    for (const [index, { source, file }] of entries.entries()) {
        try {
            const prefix = source.prefix ?? await sources.prefix(source.path, file);
            if (hasRasterSignature(prefix)) { admitted.push(index); }
            else { facts[index] = { problem: "unsupported-content" }; }
        } catch (error) { facts[index] = failedInspection(error); }
    }
    if (admitted.length === 0) { return facts; }
    const paths = admitted.map((index) => app.toolPath(entries[index].source.path));
    const text = await app.run(buildHeaderArgv(tools.vipsheader, paths), message("operationCheckingHeaders"), SOURCE_HEADER_OPTIONS);
    const parsed = paths.length === 1 ? [readMetadata(text, paths[0])] : readMetadataBatch(text, paths);
    const confirmed = await confirmBatch(app, tools.vipsheader, paths, parsed);
    for (const [index, image] of confirmed.entries()) {
        const source = admitted[index];
        facts[source] = await qualifiedFacts(sources, entries[source].source.path, image);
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
    return {
        batches: (candidates) => batchesFor(app, tools, candidates),
        inspectBatch: (sources, entries) => inspectBatch(app, tools, sources, entries),
        inspectOne: (sources, entry) => readOne(app, tools, sources, entry)
    };
}
module.exports = { imageInspection };
