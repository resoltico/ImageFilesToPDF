"use strict";

const { materializePrivateFile, reportFileCleanup: reportPrivateFileCleanup } = require("../private-file.js");

const CLEANUP_FAILED = "engineFileCleanupFailed";
const ENGINE_FILE = {
    folderPrefix: "iftp-engine-",
    filename: "engine.cjs",
    messages: {
        directory: "engineDirectoryUnavailable",
        write: "engineFileWriteFailed",
        verify: "engineFileUnverified",
        cleanup: CLEANUP_FAILED
    }
};

function materializeEngine(bundle, temporaryDirectory) {
    return materializePrivateFile(() => bundle.source, ENGINE_FILE, temporaryDirectory);
}

function reportFileCleanup(error, release) {
    reportPrivateFileCleanup(error, release, CLEANUP_FAILED);
}

module.exports = { materializeEngine, reportFileCleanup };
