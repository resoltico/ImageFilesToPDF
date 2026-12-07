"use strict";

const fs = require("node:fs");
const { randomUUID } = require("node:crypto");
const { message, issueMessage } = require("../core/messages.js");
const { OperationError } = require("../core/errors.js");
const { ISSUE } = require("../core/outcomes.js");
const { dirname } = require("../core/paths.js");
const { nativePathProblem } = require("./paths.js");
const { identity, entryIdentity, identityOnDevice, BIGINT } = require("./path-observation.js");
const { readVolumeIdentity } = require("./publication-volume.js");
const { copyPrivate } = require("./file-access.js");
const { filesystemFailure, classifyPublicationError } = require("./filesystem-failure.js");

function cleanupIssue(error, path) {
    if (!(error instanceof OperationError) && !nativePathProblem(error) && !filesystemFailure(error) &&
        !["EBUSY", "ENOTEMPTY", "EEXIST"].includes(error?.code)) { throw error; }
    return { ...issueMessage(ISSUE.cleanup, "cleanup", "stagingCleanupFailed"), diagnostic: { path, message: error.message } };
}

async function copyBeside(...args) {
    try { return await copyPrivate(...args); }
    catch (error) { throw classifyPublicationError(error); }
}

function matchesParent(stats, recorded, volume) {
    // Some card drivers synthesize a root birth time from its current contents.
    // The verified volume has exactly one root and its live device still has to match.
    return volume?.root
        ? identity(stats) === recorded.slice(0, recorded.lastIndexOf(":"))
        : entryIdentity(stats) === recorded;
}

function reattachedStaging(area, parent, volume) {
    const path = dirname(area.directory);
    if (!area.volume || volume?.uuid !== area.volume.uuid || volume.root !== area.volume.root) {
        throw new OperationError(message("destinationChanged", { path }));
    }
    const rebound = {
        ...area,
        parentIdentity: identityOnDevice(area.parentIdentity, parent.dev, volume.root),
        owned: identityOnDevice(area.owned, parent.dev),
        fileIdentity: identityOnDevice(area.fileIdentity, parent.dev)
    };
    if (!matchesParent(parent, rebound.parentIdentity, volume) ||
        (area.owned && !rebound.owned) || (area.fileIdentity && !rebound.fileIdentity)) {
        throw new OperationError(message("destinationChanged", { path }));
    }
    return rebound;
}

function stagingParent(files, path) {
    const observed = files.checked(path);
    if (observed.kind !== "directory" || !observed.identity) {
        throw new OperationError(message("destinationDirectoryUnverified", { directory: path }));
    }
    return observed.stats;
}

function confirmedStagingVolume(files, area, path, observed) {
    const parent = dirname(area.directory);
    if (!area.volume || !observed.entryIdentity || observed.entryIdentity !== area.fileIdentity || parent !== dirname(path)) { return null; }
    try {
        return matchesParent(stagingParent(files, parent), area.parentIdentity, area.volume) ? area.volume.uuid : null;
    } catch (error) {
        if (!(error instanceof OperationError) && !nativePathProblem(error)) { throw error; }
        return null;
    }
}

function stagingOperations(files, mac) {
    function requireStagingParent(area) {
        const path = dirname(area.directory);
        if (!matchesParent(stagingParent(files, path), area.parentIdentity, area.volume)) {
            throw new OperationError(message("destinationChanged", { path }));
        }
    }

    function stagingVolume(area) {
        return readVolumeIdentity(mac, dirname(area.directory));
    }

    function stagingArea(file) {
        const parent = dirname(file);
        const directory = `${parent}.ImageFilesToPDF-${randomUUID()}`;
        return { directory, file: `${directory}/ready.pdf`, parentIdentity: entryIdentity(stagingParent(files, parent)), volume: null, owned: "" };
    }

    function openStaging(area) {
        requireStagingParent(area);
        try { fs.mkdirSync(area.directory, { mode: 0o700 }); }
        catch (error) {
            if (["denied", "unsupported"].includes(filesystemFailure(error))) { return false; }
            throw classifyPublicationError(error);
        }
        const stat = fs.lstatSync(area.directory, BIGINT);
        requireStagingParent(area);
        area.owned = entryIdentity(stat);
        if (!area.owned) { throw new OperationError(message("stagingDirectoryUnverified")); }
        return true;
    }

    function closeStaging(area, recovering = false) {
        try {
            requireStagingParent(area);
            const stat = fs.lstatSync(area.directory, { ...BIGINT, throwIfNoEntry: !recovering });
            requireStagingParent(area);
            if (!stat) { return []; }
            if (stat.isDirectory() && area.owned && area.owned === entryIdentity(stat)) {
                const file = fs.lstatSync(area.file, { ...BIGINT, throwIfNoEntry: false });
                const expected = area.fileIdentity;
                if (file && (recovering || expected) && (!expected || !file.isFile() || entryIdentity(file) !== expected)) {
                    throw new OperationError(message("stagingFileOwnershipLost"));
                }
                requireStagingParent(area);
                if (file) { fs.rmSync(area.file, { force: true }); }
                fs.rmdirSync(area.directory);
                return [];
            }
            throw new OperationError(message("stagingDirectoryOwnershipLost"));
        } catch (error) {
            return [cleanupIssue(error, area.directory)];
        }
    }

    async function recoverStaging(area) {
        try {
            const observed = mac ? reattachedStaging(area, stagingParent(files, dirname(area.directory)), await stagingVolume(area)) : area;
            return closeStaging({ ...observed, file: `${area.directory}/ready.pdf` }, true);
        } catch (error) { return [cleanupIssue(error, area.directory)]; }
    }

    return { stagingArea, stagingVolume, openStaging, closeStaging, recoverStaging, copyBeside,
        confirmedStagingVolume: (area, path, observed) => confirmedStagingVolume(files, area, path, observed) };
}

module.exports = { stagingOperations, stagingParent, matchesParent };
