"use strict";

const fs = require("node:fs");
const { randomUUID } = require("node:crypto");
const { message, issueMessage } = require("../core/messages.js");
const { OperationError } = require("../core/errors.js");
const { ISSUE } = require("../core/outcomes.js");
const { dirname } = require("../core/paths.js");
const { nativePathProblem } = require("./paths.js");
const { identity, BIGINT } = require("./path-observation.js");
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

function stagingOperations(files, mac) {
    function stagingParent(path) {
        const observed = files.checked(path);
        if (observed.kind !== "directory" || !observed.identity) {
            throw new OperationError(message("destinationDirectoryUnverified", { directory: path }));
        }
        // Device numbers may be reused when a different volume takes a mount slot.
        return `${observed.identity}:${observed.stats.birthtimeNs}`;
    }

    function requireStagingParent(area) {
        const path = dirname(area.directory);
        if (stagingParent(path) !== area.parentIdentity) {
            throw new OperationError(message("destinationChanged", { path }));
        }
    }

    function stagingVolume(area) {
        return mac ? mac.request({ type: "volumeUUID", path: dirname(area.directory) }) : null;
    }

    function stagingArea(file) {
        const parent = dirname(file);
        const directory = `${parent}.ImageFilesToPDF-${randomUUID()}`;
        return { directory, file: `${directory}/ready.pdf`, parentIdentity: stagingParent(parent), volume: null, owned: "" };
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
        area.owned = identity(stat);
        if (!area.owned) { throw new OperationError(message("stagingDirectoryUnverified")); }
        return true;
    }

    function closeStaging(area, allowMissing = false) {
        try {
            requireStagingParent(area);
            const stat = fs.lstatSync(area.directory, { ...BIGINT, throwIfNoEntry: !allowMissing });
            requireStagingParent(area);
            if (!stat) { return []; }
            if (stat.isDirectory() && area.owned && area.owned === identity(stat)) {
                const file = fs.lstatSync(area.file, { ...BIGINT, throwIfNoEntry: false });
                if (file && area.fileIdentity && identity(file) !== area.fileIdentity) {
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
        if (mac) {
            try {
                requireStagingParent(area);
                if (!area.volume || await stagingVolume(area) !== area.volume) {
                    throw new OperationError(message("destinationChanged", { path: dirname(area.directory) }));
                }
            } catch (error) { return [cleanupIssue(error, area.directory)]; }
        }
        return closeStaging({ ...area, file: `${area.directory}/ready.pdf` }, true);
    }

    return { stagingArea, stagingVolume, openStaging, closeStaging, recoverStaging, copyBeside };
}

module.exports = { stagingOperations };
