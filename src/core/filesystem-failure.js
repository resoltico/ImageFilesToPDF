"use strict";

const FAILURES = Object.freeze({
    "no-space": "filesystemNoSpace",
    "read-only": "filesystemReadOnly",
    unsupported: "filesystemUnsupported",
    denied: "filesystemDenied",
    missing: "filesystemMissing",
    "not-a-folder": "filesystemMissing",
    "in-use": "fileInUse"
});

const FILESYSTEM_MESSAGES = Object.freeze({
    planExclusiveCreateExpected: "On {path}, the PDF can be seen while it is being written.",
    filesystemNoSpace: "The destination volume has insufficient free space.",
    filesystemReadOnly: "The destination is on a read-only volume.",
    filesystemUnsupported: "The destination filesystem does not support a safe save.",
    filesystemDenied: "Permission to save to the destination was denied.",
    filesystemMissing: "The destination folder no longer exists."
});

module.exports = { FAILURES, FILESYSTEM_MESSAGES };
