"use strict";

const { issueMessage } = require("../core/messages.js");
const { FAILURES } = require("../core/filesystem-failure.js");
const { OperationError } = require("../core/errors.js");
const { setupDirectoryProblem } = require("../core/setup.js");
const { PATH_PROBLEM } = require("../core/path-refusal.js");

const FILESYSTEM_ERRORS = Object.freeze({
    ENOSPC: "no-space", EDQUOT: "no-space", EROFS: "read-only",
    ENOTSUP: "unsupported", EOPNOTSUPP: "unsupported", ENOSYS: "unsupported",
    EACCES: "denied", EPERM: "denied", ENOENT: "missing", ENOTDIR: "not-a-folder",
    ELOOP: "link", ENAMETOOLONG: "name-too-long", EIO: "io", EBUSY: "in-use",
    EEXIST: "exists", EXDEV: "cross-device", EFBIG: "file-too-large"
});

const PATH_FAILURES = Object.freeze({
    missing: PATH_PROBLEM.missing, "not-a-folder": PATH_PROBLEM.notDirectory, link: PATH_PROBLEM.link,
    denied: PATH_PROBLEM.unreadable, io: PATH_PROBLEM.unexaminable, "name-too-long": PATH_PROBLEM.unexaminable,
    "in-use": PATH_PROBLEM.inUse
});

function filesystemFailure(error) {
    return Object.hasOwn(FILESYSTEM_ERRORS, error?.code) ? FILESYSTEM_ERRORS[error.code] : undefined;
}

function nativePathProblem(error) { return PATH_FAILURES[filesystemFailure(error)]; }

function classifyPublicationError(error) {
    const problem = filesystemFailure(error);
    if (!Object.hasOwn(FAILURES, problem)) { return error; }
    const issue = issueMessage("publication", "publication", FAILURES[problem], { filesystem: problem });
    return new OperationError(issue.message, { cause: error,
        issues: [{ ...issue, diagnostic: { code: error.code, message: error.message } }] });
}

function setupEnvironmentError(error, variable, value) {
    const kind = filesystemFailure(error);
    const problem = kind === "not-a-folder" ? "missing" : kind;
    const knownSetupProblem = problem === "name-too-long" || Object.hasOwn(FAILURES, problem);
    const issue = setupDirectoryProblem(variable, value, knownSetupProblem ? problem : undefined);
    return new OperationError(issue.message, { cause: error,
        issues: [{ ...issue, diagnostic: { code: error.code, message: error.message } }] });
}

module.exports = { filesystemFailure, nativePathProblem, classifyPublicationError, setupEnvironmentError };
