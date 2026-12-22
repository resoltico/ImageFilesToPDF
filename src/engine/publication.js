"use strict";
const { message } = require("../core/messages.js");
const fs = require("node:fs");
const { platform, umask } = require("node:process");
const { OperationError } = require("../core/errors.js");
const { PathRefusal, PATH_PROBLEM } = require("../core/path-refusal.js");
const { windowsClaim } = require("./platform/windows-claim.js");
const { basename, dirname } = require("../core/paths.js");
const { pdfFacts, storedNames, identity, UNKNOWN_FILE } = require("./filesystem.js");
const { filesystemFailure, nativePathProblem } = require("./filesystem-failure.js");
const { claimVerification, comparePublishedCopies } = require("./publication-verification.js");
const { publicationVolumeObservations } = require("./publication-volume.js");
const { stagingOperations } = require("./publication-staging.js");
const { exclusiveCreateClaim } = require("./exclusive-create.js");
const DELIVERABLE_MODE = 0o666;

function claimFailure(problem) {
    if (["exists", "cross-device", "unsupported"].includes(problem)) { return problem; }
    return ["denied", "read-only", "missing", "not-a-folder", "no-space", "in-use"].includes(problem) ? "denied" : "unknown";
}

function same(actual, expected) {
    return Boolean(actual.identity) && actual.identity === expected.identity && actual.size === expected.size;
}

function facts(file) {
    try { return pdfFacts(file); }
    catch (error) {
        if (["missing", "not-a-folder"].includes(filesystemFailure(error))) { return UNKNOWN_FILE; }
        throw error;
    }
}

function recoveryFacts(file) {
    try { return pdfFacts(file); }
    catch (error) {
        const problem = nativePathProblem(error);
        if (problem === PATH_PROBLEM.missing) { return null; }
        if (!problem) { throw error; }
        throw new OperationError(message("interruptedValidationDeferred", { path: file }), {
            cause: error, diagnostic: { path: file, code: error.code, message: error.message }
        });
    }
}

const MAC_RENAME_ERRORS = {
    1: "denied", 2: "missing", 13: "denied", 16: "in-use", 17: "exists", 18: "cross-device",
    28: "no-space", 30: "read-only", 45: "unsupported", 66: "exists", 78: "unsupported"
};

function windowsLinkRefusal(from, to) {
    const target = fs.lstatSync(to, { throwIfNoEntry: false, bigint: true });
    const source = facts(from);
    if (!source.identity) { return "unknown"; }
    if (!target) { return "unsupported"; }
    const id = identity(target);
    return id && id !== source.identity ? "exists" : "unknown";
}

function setDeliverableMode(file) {
    // eslint-disable-next-line no-bitwise -- Open the verified staging leaf without following links.
    const fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
    try {
        if (!fs.fstatSync(fd).isFile()) { throw new OperationError(message("stagingFileOwnershipLost")); }
        // eslint-disable-next-line no-bitwise -- A public PDF uses the process's ordinary creation mask.
        fs.fchmodSync(fd, DELIVERABLE_MODE & ~umask());
    } finally { fs.closeSync(fd); }
}

function linkClaim(files, windows, parents) {
    return function link(from, to) {
        parents.delete(to);
        let linking = false;
        try {
            const directory = files.directoryIdentity(dirname(to));
            if (platform !== "win32" && !windows) { setDeliverableMode(from); }
            linking = true;
            fs.linkSync(from, to);
            parents.set(to, { directory });
            return { state: "created", strategy: "hard-link" };
        } catch (error) {
            const filesystem = filesystemFailure(error);
            let state = claimFailure(filesystem);
            if (linking && error.code === "EPERM") { state = "unsupported"; }
            if (state === "exists") {
                try { if (!fs.lstatSync(to, { throwIfNoEntry: false })) { state = "unknown"; } }
                catch { state = "unknown"; }
            }
            if (windows && linking && error.code === "EISDIR") {
                // libuv can report EISDIR for Windows ERROR_INVALID_FUNCTION on a hard link.
                try {
                    state = windowsLinkRefusal(from, to);
                } catch { state = "unknown"; }
            }
            return { state, diagnostic: { code: error.code, message: error.message }, filesystem };
        }
    };
}

function occupant(path) {
    try {
        const stats = fs.lstatSync(path, { throwIfNoEntry: false, bigint: true });
        return stats ? { directory: stats.isDirectory() } : null;
    } catch (error) {
        if (!["denied", "not-a-folder", "name-too-long", "io", "in-use"].includes(filesystemFailure(error))) { throw error; }
        return undefined;
    }
}

async function inspectParent(files, directory, windows) {
    const found = files.checked(directory);
    if (found.kind === "file" || found.kind === "other") { throw new PathRefusal(PATH_PROBLEM.notDirectory); }
    if (found.kind !== "directory" || !found.identity) { throw new OperationError(message("destinationDirectoryUnverified", { directory })); }
    // eslint-disable-next-line no-bitwise -- Reading and traversing the destination are independent permissions.
    fs.accessSync(directory, fs.constants.R_OK | fs.constants.X_OK);
    if (windows) {
        const problem = await windows.addFileProblem(directory);
        if (problem) { throw new PathRefusal(problem); }
        return found.identity;
    }
    try { fs.accessSync(directory, fs.constants.W_OK); }
    catch (error) {
        if (filesystemFailure(error) === "read-only") { throw new PathRefusal(PATH_PROBLEM.readOnly, error); }
        if (filesystemFailure(error) === "denied") { throw new PathRefusal(PATH_PROBLEM.notWritable, error); }
        throw error;
    }
    return found.identity;
}

function observeMacClaim({ from, to, original, directory }, reported, files, parents) {
    if (files.directoryIdentity(dirname(to)) !== directory) { return { state: "unknown", diagnostic: reported }; }
    const remaining = facts(from);
    const target = facts(to);
    if (!fs.lstatSync(from, { throwIfNoEntry: false }) && same(target, original)) {
        parents.set(to, { directory });
        return { state: "created", strategy: "exclusive-rename" };
    }
    if (!same(remaining, original)) { return { state: "unknown", diagnostic: reported }; }
    const filesystem = reported?.status === -1 ? MAC_RENAME_ERRORS[reported.errno] : undefined;
    const state = claimFailure(filesystem);
    if (state === "exists" && !fs.lstatSync(to, { throwIfNoEntry: false })) { return { state: "unknown", diagnostic: reported }; }
    return { state, diagnostic: reported, ...(filesystem ? { filesystem } : {}) };
}

function macClaim(files, mac, parents) {
    return async (from, to) => {
        const directory = files.directoryIdentity(dirname(to));
        const original = facts(from);
        const result = await Promise.resolve().then(() => mac.request({ type: "renameExclusive", from, to }))
            .then((reported) => ({ reported }), (error) => ({ error }));
        if (Object.hasOwn(result, "error")) { return { state: "unknown", diagnostic: { message: String(result.error) } }; }
        try { return observeMacClaim({ from, to, original, directory }, result.reported, files, parents); }
        catch (error) { return { state: "unknown", diagnostic: { message: error.message } }; }
    };
}

function matchingNames(entries, requested) {
    const names = entries.flatMap(({ name, problem }) => name === undefined || problem ? [] : [name]);
    const exact = names.filter((name) => name === requested);
    if (exact.length > 0) { return exact; }
    return names.length === entries.length ? names.filter((name) => name.normalize("NFC") === requested.normalize("NFC")) : [];
}

async function claimHint(directory, mac) {
    if (!mac) { return "unknown"; }
    const filesystem = await mac.request({ type: "filesystem", path: directory });
    return ["msdos", "exfat"].includes(filesystem) ? "exclusive-create-expected" : "unknown";
}

function destinationOperations(files, mac, windows) {
    const parents = new Map();
    const link = linkClaim(files, windows, parents);

    function actualPath(file, expected, verifiedParent) {
        const folder = dirname(file), requested = basename(file);
        const claim = parents.get(file);
        const directory = verifiedParent ?? claim?.directory ?? files.directoryIdentity(folder);
        if (directory !== files.directoryIdentity(folder) || !same(facts(file), expected)) {
            throw new OperationError(message("publishedPdfIdentityUnverified"));
        }
        const candidates = matchingNames(storedNames(folder), requested);
        const matching = candidates.map((name) => folder + name).filter((candidate) => same(facts(candidate), expected));
        if ((claim?.held && !same(claim.held(), expected)) || matching.length !== 1 || !same(facts(file), expected) || !same(facts(matching[0]), expected) || directory !== files.directoryIdentity(folder)) {
            throw new OperationError(message("publishedPdfNameAmbiguous"));
        }
        parents.delete(file);
        return matching[0];
    }

    const exclusiveRename = windows ? windowsClaim(windows, files.directoryIdentity, facts, (file, directory, held) => {
        parents.set(file, { directory, held });
    }) : macClaim(files, mac, parents);
    const { rebindPublicCopy } = publicationVolumeObservations(mac, recoveryFacts);
    const verification = claimVerification(files, mac);
    const exclusiveCreate = exclusiveCreateClaim(files.directoryIdentity, actualPath, verification);
    return {
        publication: { facts, recoveryFacts, comparePublishedCopies, settleExclusiveClaim: verification.settleExclusiveClaim,
            rebindPublicCopy, link, actualPath, exclusiveCreate, ...(windows || mac ? { rename: exclusiveRename } : {}) },
        operations: stagingOperations(files, mac),
        destinationNames: {
            recoverAutomatic: Boolean(windows),
            directoryIdentity: files.directoryIdentity,
            async inspectParent(directory) {
                try { return await inspectParent(files, directory, windows); }
                catch (error) {
                    if (error instanceof PathRefusal) { throw error; }
                    const kind = filesystemFailure(error);
                    const problem = { "read-only": PATH_PROBLEM.readOnly, io: PATH_PROBLEM.unreadable,
                        link: PATH_PROBLEM.unexaminable }[kind] ?? nativePathProblem(error);
                    if (!problem) { throw error; }
                    throw new PathRefusal(problem, error);
                }
            },
            claimHint: (directory) => claimHint(directory, mac),
            occupant
        }
    };
}

module.exports = { destinationOperations };
