"use strict";
const { message } = require("../core/messages.js");
const fs = require("node:fs");
const path = require("node:path");
const { platform } = require("node:process");
const { Buffer } = require("node:buffer");
const { TextDecoder } = require("node:util");
const { OperationError, isUserCanceled } = require("../core/errors.js");
const { captureIssue, changedSourceIssue } = require("../core/source-policy.js");
const { ordinaryWindowsPath } = require("./path-syntax.js");
const { WINDOWS, standardize } = require("./paths.js");
const { countPng } = require("../core/png-count.js");
const { SIGNATURE_BYTES } = require("../core/raster-signatures.js");
const { crc32 } = require("node:zlib");

const BIGINT = { bigint: true };
const DECODER = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
const BLOCK_SIZE = 1048576;
const MAC_SYSTEM_ALIASES = new Map([["/tmp", "/private/tmp"], ["/var", "/private/var"]]);
const PRIVATE_FILE_MODE = 0o600;
const NO_INODE = 0n;
const UNKNOWN_FILE = Object.freeze({ identity: "", size: -1 });

function identity(stats) {
    return stats?.ino > NO_INODE ? `${stats.dev}:${stats.ino}` : "";
}

function entryVersion(stats) {
    return [stats.mtimeNs, stats.ctimeNs, stats.birthtimeNs, stats.size].join(":");
}

function fileFacts(stats) {
    const id = stats?.isFile() ? identity(stats) : "";
    if (!id) { throw new OperationError(message("sourceIdentityUnverified")); }
    return { identity: id, size: String(stats.size), version: entryVersion(stats) };
}

function sameFile(left, right) { return left.identity === right.identity && left.version === right.version; }

function pathPrefixes(file) {
    const { root } = path.parse(file);
    let prefix = root.replace(/\\/gu, "/");
    return [prefix, ...file.slice(root.length).split("/").filter(Boolean).map((part) => {
        prefix = `${prefix.endsWith("/") ? prefix : `${prefix}/`}${part}`;
        return prefix;
    })];
}

function kindOf(stats) {
    if (stats.isSymbolicLink()) { return "link"; }
    if (stats.isDirectory()) { return "directory"; }
    return stats.isFile() ? "file" : "other";
}

function validMacFacts(record) {
    return typeof record?.package === "boolean" && typeof record.alias === "boolean" && typeof record.hidden === "boolean";
}

async function macAttributes(mac, { prefixes, leaf, kind }) {
    // checkedPath already verifies the two macOS system symlinks by their exact targets.
    const paths = [...prefixes.filter((part) => !MAC_SYSTEM_ALIASES.has(part)), leaf];
    const records = await mac.request({ type: "packages", paths });
    if (!Array.isArray(records) || records.length !== paths.length || !records.every(validMacFacts)) { return { kind: "unexaminable" }; }
    const { hidden } = records.at(-1);
    if (records.some((record) => record.alias)) { return { kind: "link", hidden }; }
    return { kind: records.some((record) => record.package) ? "package" : kind, hidden };
}

function checkedPath(file) {
    const prefixes = pathPrefixes(standardize(file));
    const leaf = prefixes.pop();
    for (const part of prefixes) {
        const stats = fs.lstatSync(part, BIGINT);
        if (!stats.isDirectory()) {
            const macAlias = platform === "darwin" && MAC_SYSTEM_ALIASES.get(part);
            if (!macAlias || !stats.isSymbolicLink() || fs.realpathSync.native(part) !== macAlias) {
                return { kind: stats.isSymbolicLink() ? "link" : "unexaminable" };
            }
        }
    }
    const stats = fs.lstatSync(leaf, BIGINT);
    return { stats, kind: kindOf(stats), prefixes, leaf, identity: identity(stats), version: entryVersion(stats) };
}

function changedSource(file) {
    const issue = changedSourceIssue(file);
    return new OperationError(message("fileIssue", { path: file, reason: issue.message }), { issues: [issue] });
}

function copyHandle(fd, out, size) {
    if (!Number.isSafeInteger(size)) { throw new OperationError(message("sourceSizeUnrepresentable")); }
    const data = Buffer.allocUnsafe(BLOCK_SIZE);
    const prefix = Buffer.alloc(Math.min(SIGNATURE_BYTES, size));
    for (let position = 0; position < size;) {
        const read = fs.readSync(fd, data, 0, Math.min(data.length, size - position), position);
        if (!read) { throw new OperationError(message("sourceEndedDuringCapture")); }
        if (position < prefix.length) { data.copy(prefix, position, 0, Math.min(read, prefix.length - position)); }
        for (let offset = 0; offset < read;) {
            const written = fs.writeSync(out, data, offset, read - offset);
            if (!written) { throw new OperationError(message("privateCopyUnwritable")); }
            offset += written;
        }
        position += read;
    }
    if (fs.fstatSync(out, BIGINT).size !== BigInt(size)) { throw new OperationError(message("privateCopySizeUnverified")); }
    return prefix;
}

function storedNames(directory) {
    return fs.readdirSync(directory, { encoding: "buffer" }).map((name) => {
        try {
            const decoded = DECODER.decode(name);
            return decoded.includes("\uFFFD") || (WINDOWS && !ordinaryWindowsPath(decoded)) ? null : decoded;
        } catch { return null; }
    }).filter((name) => name !== null);
}

function readable(file) {
    try { fs.accessSync(file, fs.constants.R_OK); return true; }
    catch { return false; }
}

function readPng(fd, size) {
    return countPng({
        checksum: crc32,
        read(position, length) {
            const data = Buffer.alloc(length);
            return data.subarray(0, fs.readSync(fd, data, 0, length, position));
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

function sourceOperations(checkedSource, hydrateCloudFile) {
    async function facts(file) {
        try {
            const found = await checkedSource(file);
            return fileFacts(found.kind === "file" ? found.stats : null);
        } catch (error) {
            if (error instanceof OperationError || isUserCanceled(error)) { throw error; }
            throw new OperationError(message("sourceAttributesUnavailable"), { cause: error });
        }
    }

    async function withSource(file, use) {
        const before = await facts(file);
        // POSIX flags reject a leaf symlink and prevent a raced FIFO from blocking.
        // eslint-disable-next-line no-bitwise -- These are independent native open flags.
        const flags = fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0) | (fs.constants.O_NONBLOCK ?? 0);
        const fd = fs.openSync(file, flags);
        try {
            const opened = fileFacts(fs.fstatSync(fd, BIGINT));
            if (!sameFile(before, opened) || !sameFile(opened, await facts(file))) { throw changedSource(file); }
            const result = use(fd, opened);
            if (!sameFile(opened, fileFacts(fs.fstatSync(fd, BIGINT))) || !sameFile(opened, await facts(file))) { throw changedSource(file); }
            return result;
        } finally { fs.closeSync(fd); }
    }

    async function admissionFacts(file, selected) {
        const before = await facts(file);
        if (selected?.version !== undefined && !sameFile(selected, before)) { throw changedSource(file); }
        if (!hydrateCloudFile || !await hydrateCloudFile(file)) { return before; }
        const after = await facts(file);
        if (before.identity !== after.identity || before.size !== after.size) { throw changedSource(file); }
        return after;
    }

    async function capture(file, destination) {
        try {
            return await withSource(file, (fd, opened) => {
                const out = fs.openSync(destination, "wx", PRIVATE_FILE_MODE);
                try {
                    const capturedPrefix = copyHandle(fd, out, Number(opened.size));
                    return { path: destination, identity: opened.identity, version: opened.version, prefix: capturedPrefix };
                }
                finally { fs.closeSync(out); }
            });
        } catch (error) {
            if (error.issues || isUserCanceled(error)) { throw error; }
            const issue = captureIssue(file, { message: error.message });
            throw new OperationError(message("fileIssue", { path: file, reason: issue.message }), { cause: error, issues: [issue] });
        }
    }

    async function prefix(file, expected) {
        try {
            return await withSource(file, (fd, opened) => {
                if (!sameFile(expected, opened)) { throw changedSource(file); }
                return readPrefix(fd, opened.size);
            });
        } catch (error) {
            if (error instanceof OperationError || isUserCanceled(error)) { throw error; }
            throw new OperationError(message("sourceAttributesUnavailable"), { cause: error });
        }
    }

    return { facts: admissionFacts, capture, readable, prefix, pngCount: (file) => withSource(file, (fd, opened) => readPng(fd, Number(opened.size))) };
}

function pathFailure(error) {
    if (isUserCanceled(error)) { throw error; }
    const kind = { ENOENT: "missing", ENOTDIR: "missing", EACCES: "unreadable", EPERM: "unreadable" }[error.code];
    return { kind: kind ?? "unexaminable" };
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

async function addWindowsFacts(windows, directory, children) {
    const listed = await windows.entries(directory);
    if (!Array.isArray(listed)) { return false; }
    const byName = new Map();
    for (const fact of listed) {
        if (typeof fact?.name !== "string" || byName.has(fact.name)) { return false; }
        byName.set(fact.name, fact.hidden);
    }
    for (const [name, child] of children) {
        const hidden = byName.get(name);
        child.attributes = typeof hidden === "boolean" ? { kind: child.entry.kind, hidden } : { kind: "unexaminable" };
    }
    return true;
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
    const children = new Map(storedNames(directory).map((name) => {
        const file = standardize(`${directory}/${name}`);
        return [name, { file, entry: observe(file) }];
    }));
    if (mac && !await addMacFacts(mac, children)) { return null; }
    if (windows && !await addWindowsFacts(windows, directory, children)) { return null; }
    return children;
}

function directoryListing(children, branch, validate) {
    async function checkStats() {
        const changed = branch.find((folder) => !matchesDirectory(observe(folder.path), folder));
        if (!changed) { return null; }
        return await validate() ?? { kind: "changed", path: changed.path };
    }
    return {
        names: [...children.keys()],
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

function activeFolders(directory, expected, explicit) {
    const branch = [{ ...expected, path: directory, explicit }];
    let { parent } = expected;
    while (parent) {
        branch.push({ ...parent, explicit: !parent.parent });
        ({ parent } = parent);
    }
    return branch.reverse();
}

function localFilesystem(windows, mac) {
    const checked = (file) => checkedPath(file);
    async function checkedSource(file) {
        if (windows && !await windows.local(file)) { return { kind: "unexaminable" }; }
        const found = checked(file);
        if (mac && ["file", "directory"].includes(found.kind)) {
            return { ...found, ...await macAttributes(mac, found) };
        }
        return found;
    }

    async function inspect(file) {
        try {
            const { kind, identity: id, version } = await checkedSource(file);
            return { kind, identity: id, version };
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

    async function entries(directory, expected, explicit) {
        const branch = activeFolders(directory, expected, explicit);
        async function validate() {
            for (const folder of branch) {
                try {
                    const kind = await folderProblem(folder.path, folder, folder.explicit);
                    if (kind) { return { kind, path: folder.path }; }
                } catch (error) {
                    if (isUserCanceled(error)) { throw error; }
                    return { kind: "unreadable", path: folder.path };
                }
            }
            return null;
        }
        try {
            const problem = await validate();
            if (problem) { return problem; }
            const children = await readChildren(directory, { mac, windows });
            if (!children) { return { kind: "unreadable", path: directory }; }
            if (!matchesDirectory(checked(directory), expected)) { return { kind: "changed", path: directory }; }
            return directoryListing(children, branch, validate);
        } catch (error) {
            if (isUserCanceled(error)) { throw error; }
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
        sources: sourceOperations(checkedSource, windows?.hydrateCloudFile)
    };
}

function pdfFacts(file) {
    const stats = fs.lstatSync(file, BIGINT);
    const size = Number(stats.size);
    return stats.isFile() && Number.isSafeInteger(size) ? { identity: identity(stats), size } : UNKNOWN_FILE;
}
module.exports = { localFilesystem, pdfFacts, storedNames, identity, BIGINT, UNKNOWN_FILE };
