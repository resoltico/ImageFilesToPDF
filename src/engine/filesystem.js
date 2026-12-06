"use strict";
const { message } = require("../core/messages.js");
const fs = require("node:fs");
const { Buffer } = require("node:buffer");
const { TextDecoder } = require("node:util");
const { OperationError, diagnosticText, isUserCanceled } = require("../core/errors.js");
const { failureIssues, ISSUE } = require("../core/outcomes.js");
const { captureIssue, changedSourceIssue, sourceIssue } = require("../core/source-policy.js");
const { ordinaryWindowsPath } = require("./path-syntax.js");
const { WINDOWS, standardize, nativePathProblem } = require("./paths.js");
const { pictureFacts } = require("../backend/picture-facts.js");
const { inspectPng } = require("../core/png-count.js");
const { SIGNATURE_BYTES } = require("../core/raster-signatures.js");
const { crc32 } = require("node:zlib");
const { copyHandle, readFileBlock } = require("./file-copy.js");
const { isFileIOError, useFileHandle } = require("./file-handles.js");

const { BIGINT, checkedPath, entryVersion, identity, sameFile } = require("./path-observation.js");
const DECODER = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
const PRIVATE_FILE_MODE = 0o600;
const UNKNOWN_FILE = Object.freeze({ identity: "", size: -1 });

function observationProblem(error) {
    return isUserCanceled(error) ? undefined : nativePathProblem(error);
}

function changedSource(file) {
    const issue = changedSourceIssue(file);
    return new OperationError(message("fileIssue", { path: file, reason: issue.message }), { issues: [issue] });
}

function sourceObservationFailure(error, file, stage = "inspection", selected = true) {
    const problem = observationProblem(error);
    if (!problem) { throw error; }
    if (selected && (error.code === "ELOOP" || error.code === "ENOTDIR")) { throw changedSource(file); }
    const code = selected && error.code === "ENOENT" ? "missing" : problem;
    const observed = selected ? code : "unexaminable";
    const issue = sourceIssue(observed, {}, { message: error.message, code: error.code });
    throw new OperationError(issue.message, { cause: error, issues: [{ ...issue, source: file, stage }] });
}

function expectedCaptureFailure(error) {
    if (isUserCanceled(error)) { return false; }
    return isFileIOError(error) || (error instanceof OperationError && failureIssues(error)[0].code === ISSUE.operation);
}

function fileFacts(stats) {
    const id = stats?.isFile() ? identity(stats) : "";
    if (!id) { throw new OperationError(message("sourceIdentityUnverified")); }
    return { identity: id, size: String(stats.size), version: entryVersion(stats) };
}
function validMacFacts(record) {
    return typeof record?.package === "boolean" && typeof record.alias === "boolean" && typeof record.hidden === "boolean";
}

async function macAttributes(mac, { prefixes, leaf, kind }) {
    const paths = [...prefixes, leaf];
    const records = await mac.request({ type: "packages", paths });
    if (!Array.isArray(records) || records.length !== paths.length || !records.every(validMacFacts)) { return { kind: "unexaminable" }; }
    const { hidden } = records.at(-1);
    if (records.some((record) => record.alias)) { return { kind: "link", hidden }; }
    return { kind: records.some((record) => record.package) ? "package" : kind, hidden };
}

async function copyExclusive(input, destination, size, { stage, checkpoint }) {
    const output = await fs.promises.open(destination, "wx", PRIVATE_FILE_MODE);
    return useFileHandle(output, destination, stage, async () => {
        const { prefix, stats } = await copyHandle(input, output, Number(size), checkpoint);
        return { prefix, output: { identity: fileFacts(stats).identity, size: Number(stats.size) } };
    });
}
async function withVerifiedFile(file, facts, stage, use) {
    const before = await facts(file);
    // eslint-disable-next-line no-bitwise -- These are independent native open flags.
    const flags = fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0) | (fs.constants.O_NONBLOCK ?? 0);
    const input = await fs.promises.open(file, flags);
    return useFileHandle(input, file, stage, async () => {
        const opened = fileFacts(await input.stat(BIGINT));
        if (!sameFile(before, opened) || !sameFile(opened, await facts(file))) { throw changedSource(file); }
        const result = await use(input, opened);
        if (!sameFile(opened, fileFacts(await input.stat(BIGINT))) || !sameFile(opened, await facts(file))) { throw changedSource(file); }
        return result;
    });
}
function privateFacts(file) { return fileFacts(fs.lstatSync(file, BIGINT)); }

async function copyPrivate(file, destination, checkpoint) {
    const result = await withVerifiedFile(file, privateFacts, "publication", (input, opened) =>
        copyExclusive(input, destination, opened.size, { stage: "publication", checkpoint }));
    return result.output;
}

async function copyForPublication(file, output, expected, checkpoint) {
    await withVerifiedFile(file, privateFacts, "publication", async (input, opened) => {
        if (opened.identity !== expected.identity || Number(opened.size) !== expected.size) {
            throw new OperationError(message("publicationOriginalUnknown"));
        }
        await copyHandle(input, output, expected.size, checkpoint);
        await output.sync();
    });
}

function confirmCopy(destination, expected) {
    const actual = privateFacts(destination);
    if (actual.identity !== expected.identity || Number(actual.size) !== expected.size) {
        throw new OperationError(message("privateCopyIdentityUnverified"));
    }
    return actual;
}

function storedNames(directory) {
    return fs.readdirSync(directory, { encoding: "buffer" }).map((bytes) => {
        let name = null;
        try { name = DECODER.decode(bytes); }
        catch (error) {
            if (error?.code !== "ERR_ENCODING_INVALID_ENCODED_DATA") { throw error; }
        }
        if (name !== null && (!WINDOWS || (ordinaryWindowsPath(name) && !/[/\\]/u.test(name)))) { return { name }; }
        // Report the observed bytes without turning them into a filesystem path.
        return { bytes: `0x${bytes.toString("hex")}` };
    });
}

function readable(file) {
    try { fs.accessSync(file, fs.constants.R_OK); return true; }
    catch (error) {
        if (!observationProblem(error)) { throw error; }
        if (["ENOENT", "ELOOP", "ENOTDIR"].includes(error.code)) { return sourceObservationFailure(error, file); }
        return false;
    }
}

function readBytes(fd, position, length, checkpoint) {
    checkpoint();
    const data = Buffer.alloc(length);
    return data.subarray(0, fs.readSync(fd, data, 0, length, position));
}

function readPng(fd, size, checkpoint) {
    return inspectPng({
        checksum: crc32,
        read(position, length) {
            return readBytes(fd, position, length, checkpoint);
        }
    }, size);
}

function readPrefix(fd, size) {
    const bytes = Buffer.alloc(Math.min(SIGNATURE_BYTES, Number(size)));
    for (let offset = 0; offset < bytes.length;) {
        const read = fs.readSync(fd, bytes, offset, bytes.length - offset, offset);
        if (read === 0) { throw new OperationError(message("sourceAttributesUnavailable")); }
        offset += read;
    }
    return bytes;
}
function listedMacAttributes(record, kind) {
    if (!validMacFacts(record)) { return { kind: "unexaminable" }; }
    const attributes = { kind, hidden: record.hidden };
    if (kind === "file" || kind === "directory") {
        if (record.alias) { attributes.kind = "link"; }
        else if (record.package) { attributes.kind = "package"; }
    }
    return attributes;
}

function sourceOperations(checkedSource, hydrateCloudFile, checkpoint) {
    async function facts(file, { stage, selected = true } = {}) {
        try {
            const found = await checkedSource(file);
            if (selected && ["link", "directory", "other"].includes(found.kind)) { throw changedSource(file); }
            return fileFacts(found.kind === "file" ? found.stats : null);
        } catch (error) { return sourceObservationFailure(error, file, stage, selected); }
    }

    async function admissionFacts(file, selected) {
        const before = await facts(file, { selected: selected !== undefined });
        if (selected?.version !== undefined && !sameFile(selected, before)) { throw changedSource(file); }
        if (!hydrateCloudFile || !await hydrateCloudFile(file)) { return before; }
        const after = await facts(file);
        if (before.identity !== after.identity || before.size !== after.size) { throw changedSource(file); }
        return after;
    }

    async function capture(file, destination, expected) {
        try {
            const copy = await withVerifiedFile(file, (source) => facts(source, { stage: "capture" }), "preparation", async (input, opened) => {
                if (!sameFile(expected, opened)) { throw changedSource(file); }
                const result = await copyExclusive(input, destination, opened.size, { stage: "preparation", checkpoint });
                return { ...result, identity: opened.identity, version: opened.version };
            });
            const { identity: id, version, prefix: signature, output } = copy;
            return { path: destination, identity: id, version, prefix: signature, owned: confirmCopy(destination, output), original: file };
        } catch (error) {
            if (error?.issues || !expectedCaptureFailure(error)) { throw error; }
            const issue = captureIssue(file, { message: diagnosticText(error) });
            throw new OperationError(message("fileIssue", { path: file, reason: issue.message }), { cause: error, issues: [issue] });
        }
    }

    async function inspectVerified(file, inspect) {
        try { return await withVerifiedFile(file, facts, "inspection", inspect); }
        catch (error) { return sourceObservationFailure(error, file); }
    }

    function prefix(file, expected) {
        return inspectVerified(file, (input, opened) => {
            if (!sameFile(expected, opened)) { throw changedSource(file); }
            return readPrefix(input.fd, opened.size);
        });
    }

    function verifyCaptured({ path: file, owned, original }) {
        try {
            if (sameFile(owned, privateFacts(file))) { return; }
        } catch (error) {
            if (!expectedCaptureFailure(error)) { throw error; }
        }
        const issue = captureIssue(original, { message: message("privateCopyIdentityUnverified") });
        throw new OperationError(message("fileIssue", { path: original, reason: issue.message }), { issues: [issue] });
    }

    return { facts: admissionFacts, capture, verifyCaptured, readable, prefix,
        pictures: (file, metadata) => inspectVerified(file, (input, opened) =>
            pictureFacts({
                read: (position, length) => readBytes(input.fd, position, length, checkpoint),
                scan: (position, length) => readFileBlock(input, { position, length }, checkpoint)
            }, Number(opened.size), metadata)),
        pngPictures: (file) => inspectVerified(file, (input, opened) => readPng(input.fd, Number(opened.size), checkpoint)) };
}
function pathFailure(error) {
    const problem = observationProblem(error);
    if (!problem) { throw error; }
    return { kind: error.code === "ENOTDIR" ? "missing" : problem };
}

function observe(file) {
    try { return checkedPath(file); }
    catch (error) { return pathFailure(error); }
}

async function addMacFacts(mac, children) {
    const observed = [...children.values()].filter(({ entry }) => entry.stats);
    if (observed.length === 0) { return true; }
    const records = await mac.request({ type: "packages", paths: observed.map(({ file }) => file) });
    if (!Array.isArray(records) || records.length !== observed.length) { return false; }
    observed.forEach((child, index) => {
        child.attributes = listedMacAttributes(records[index], child.entry.kind);
    });
    return true;
}

function addWindowsFacts(listed, children, count) {
    if (!Array.isArray(listed) || listed.length !== count) { return false; }
    const byName = new Map();
    for (const fact of listed) {
        if (typeof fact?.name !== "string" || byName.has(fact.name)) { return false; }
        byName.set(fact.name, fact.hidden);
    }
    for (const [name, child] of children) {
        const hidden = byName.get(name);
        child.attributes = typeof hidden === "boolean" ? { kind: child.entry.kind, hidden } : { kind: "unexaminable" };
    }
    return [...children.values()].every(({ attributes }) => typeof attributes.hidden === "boolean");
}

function matchesDirectory(current, expected) {
    return current.kind === "directory" && Boolean(expected.identity) && sameFile(current, expected);
}

function listedEntry({ file, entry, attributes }) {
    if (!entry.stats) { return { kind: entry.kind }; }
    const current = observe(file);
    if (!entry.identity) { return { kind: "unexaminable" }; }
    if (current.kind !== entry.kind || !sameFile(current, entry)) { return { kind: "changed" }; }
    return { kind: entry.kind, identity: entry.identity, version: entry.version, ...attributes };
}

async function readChildren(directory, { mac, windows }) {
    const native = await windows?.entries(directory);
    if (native?.kind === "too-large") { return native; }
    const observed = storedNames(directory);
    const children = new Map(observed.filter(({ name }) => name !== undefined).map(({ name }) => {
        const file = standardize(`${directory}/${name}`);
        return [name, { file, entry: observe(file) }];
    }));
    if (mac && !await addMacFacts(mac, children)) { return null; }
    if (windows && !addWindowsFacts(native, children, observed.length)) { return null; }
    return { children, unrepresentable: observed.flatMap(({ bytes }) => bytes ? [bytes] : []).sort() };
}

function directoryListing({ children, unrepresentable }, branch, validate) {
    async function checkStats() {
        const changed = branch.find((folder) => !matchesDirectory(observe(folder.path), folder));
        if (!changed) { return null; }
        return await validate() ?? { kind: "changed", path: changed.path };
    }
    return {
        names: [...children.keys()], unrepresentable,
        validate,
        async inspect(name) {
            const before = await checkStats();
            if (before) { return { folder: before.kind, path: before.path }; }
            const child = listedEntry(children.get(name));
            const after = await checkStats();
            return after ? { folder: after.kind, path: after.path } : child;
        }
    };
}

function activeAncestors(expected) {
    const ancestors = [];
    let { parent } = expected;
    while (parent) {
        ancestors.push({ ...parent, explicit: !parent.parent });
        ({ parent } = parent);
    }
    return ancestors.reverse();
}

function localFilesystem(windows, mac, checkpoint = () => undefined) {
    const checked = (file) => checkedPath(file);
    async function checkedSource(file, withAncestors) {
        if (windows && !await windows.local(file)) { return { kind: "unexaminable" }; }
        const found = checkedPath(file, withAncestors);
        if (mac && ["file", "directory"].includes(found.kind)) {
            return { ...found, ...await macAttributes(mac, found) };
        }
        return found;
    }

    async function inspect(file, withAncestors) {
        try {
            const { kind, identity: id, version, ancestors } = await checkedSource(file, withAncestors);
            return { kind, identity: id, version, ...(withAncestors && kind === "directory" ? { ancestors } : {}) };
        } catch (error) { return pathFailure(error); }
    }

    async function folderProblem(directory, expected, explicit) {
        const found = await checkedSource(directory);
        if (found.kind === "unexaminable" || !expected.identity) { return "unreadable"; }
        if (found.kind !== "directory" || found.identity !== expected.identity) { return "changed"; }
        const hidden = !explicit && (windows ? await windows.hidden(directory) : found.hidden);
        if (!explicit && windows && typeof hidden !== "boolean") { return "unreadable"; }
        if (!matchesDirectory(checked(directory), found)) { return "changed"; }
        if (hidden) { return "hidden"; }
        return matchesDirectory(found, expected) ? null : "changed";
    }

    async function validateFolder(folder) {
        try {
            const kind = await folderProblem(folder.path, folder, folder.explicit);
            return kind ? { kind, path: folder.path } : null;
        } catch (error) {
            if (isUserCanceled(error) || (!(error instanceof OperationError) && !nativePathProblem(error))) { throw error; }
            return { kind: "unreadable", path: folder.path };
        }
    }

    async function entries(directory, expected, explicit) {
        const ancestors = activeAncestors(expected);
        const selected = { ...expected, path: directory, explicit };
        async function validate() {
            for (const folder of ancestors) {
                const problem = await validateFolder(folder);
                if (problem) { return problem; }
            }
            return validateFolder(selected);
        }
        try {
            const problem = await validate();
            if (problem) { return problem; }
            const children = await readChildren(directory, { mac, windows });
            if (!matchesDirectory(checked(directory), expected)) { return { kind: "changed", path: directory }; }
            if (!children) { return { kind: "unreadable", path: directory }; }
            if (children.kind === "too-large") { return { ...children, path: directory }; }
            return directoryListing(children, [...ancestors, selected], validate);
        } catch (error) {
            if (isUserCanceled(error) || (!(error instanceof OperationError) && !nativePathProblem(error))) { throw error; }
            return { kind: "unreadable", path: directory };
        }
    }
    function directoryIdentity(directory) {
        const found = checked(directory);
        if (found.kind !== "directory" || !found.identity) { throw new OperationError(message("destinationDirectoryUnverified", { directory })); }
        return found.identity;
    }

    return {
        checked, directoryIdentity,
        tree: { inspect, entries, standardize },
        sources: sourceOperations(checkedSource, windows?.hydrateCloudFile, checkpoint)
    };
}
function pdfFacts(file) {
    const stats = fs.lstatSync(file, BIGINT);
    const size = Number(stats.size);
    return stats.isFile() && Number.isSafeInteger(size) ? { identity: identity(stats), size, version: String(stats.mtimeNs) } : UNKNOWN_FILE;
}
module.exports = { localFilesystem, copyPrivate, copyForPublication, pdfFacts, storedNames, identity, BIGINT, UNKNOWN_FILE };
