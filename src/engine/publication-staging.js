"use strict";

const fs = require("node:fs");
const { randomUUID } = require("node:crypto");
const { message, issueMessage } = require("../core/messages.js");
const { OperationError } = require("../core/errors.js");
const { ISSUE } = require("../core/outcomes.js");
const { dirname } = require("../core/paths.js");
const { nativePathProblem } = require("./paths.js");
const { entryIdentity, BIGINT } = require("./path-observation.js");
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

function identityOnDevice(recorded, device) {
    if (!recorded || recorded.endsWith(":0")) { return undefined; }
    return `${device}${recorded.slice(recorded.indexOf(":"))}`;
}

function reattachedStaging(area, parent, volume) {
    const rebound = {
        ...area,
        parentIdentity: identityOnDevice(area.parentIdentity, parent.dev),
        owned: identityOnDevice(area.owned, parent.dev),
        fileIdentity: identityOnDevice(area.fileIdentity, parent.dev)
    };
    // A UUID proves which volume owns these inodes. The live checks below
    // still require that each path belongs to the device we just observed.
    if (!area.volume || volume !== area.volume || entryIdentity(parent) !== rebound.parentIdentity ||
        (area.owned && !rebound.owned) || (area.fileIdentity && !rebound.fileIdentity)) {
        throw new OperationError(message("destinationChanged", { path: dirname(area.directory) }));
    }
    return rebound;
}

function stagingOperations(files, mac) {
    function stagingParent(path) {
        const observed = files.checked(path);
        if (observed.kind !== "directory" || !observed.identity) {
            throw new OperationError(message("destinationDirectoryUnverified", { directory: path }));
        }
        return observed.stats;
    }

    function requireStagingParent(area) {
        const path = dirname(area.directory);
        if (entryIdentity(stagingParent(path)) !== area.parentIdentity) {
            throw new OperationError(message("destinationChanged", { path }));
        }
    }

    function stagingVolume(area) {
        return mac ? mac.request({ type: "volumeUUID", path: dirname(area.directory) }) : null;
    }

    function stagingArea(file) {
        const parent = dirname(file);
        const directory = `${parent}.ImageFilesToPDF-${randomUUID()}`;
        return { directory, file: `${directory}/ready.pdf`, parentIdentity: entryIdentity(stagingParent(parent)), volume: null, owned: "" };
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

    function closeStaging(area, allowMissing = false) {
        try {
            requireStagingParent(area);
            const stat = fs.lstatSync(area.directory, { ...BIGINT, throwIfNoEntry: !allowMissing });
            requireStagingParent(area);
            if (!stat) { return []; }
            if (stat.isDirectory() && area.owned && area.owned === entryIdentity(stat)) {
                const file = fs.lstatSync(area.file, { ...BIGINT, throwIfNoEntry: false });
                if (file && area.fileIdentity && (!file.isFile() || entryIdentity(file) !== area.fileIdentity)) {
                    throw new OperationError(message("stagingFileOwnershipLost"));
                }
                requireStagingParent(area);
                fs.rmSync(area.file, { force: true });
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
            const observed = mac ? reattachedStaging(area, stagingParent(dirname(area.directory)), await stagingVolume(area)) : area;
            return closeStaging({ ...observed, file: `${area.directory}/ready.pdf` }, true);
        } catch (error) { return [cleanupIssue(error, area.directory)]; }
    }

    return { stagingArea, stagingVolume, openStaging, closeStaging, recoverStaging, copyBeside };
}

module.exports = { stagingOperations };
