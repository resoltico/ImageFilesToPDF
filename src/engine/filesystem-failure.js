"use strict";

const { issueMessage } = require("../core/messages.js");
const { FAILURES } = require("../core/filesystem-failure.js");
const { OperationError } = require("../core/errors.js");
const { setupDirectoryProblem } = require("../core/setup.js");

const FILESYSTEM_ERRORS = Object.freeze({
    ENOSPC: "no-space", EDQUOT: "no-space", EROFS: "read-only",
    ENOTSUP: "unsupported", EOPNOTSUPP: "unsupported", ENOSYS: "unsupported",
    EACCES: "denied", EPERM: "denied", ENOENT: "missing", ENOTDIR: "missing"
});

function filesystemFailure(error) {
    return Object.hasOwn(FILESYSTEM_ERRORS, error?.code) ? FILESYSTEM_ERRORS[error.code] : undefined;
}

function classifyPublicationError(error) {
    const problem = filesystemFailure(error);
    if (!problem) { return error; }
    const issue = issueMessage("publication", "publication", FAILURES[problem], { filesystem: problem });
    return new OperationError(issue.message, { cause: error,
        issues: [{ ...issue, diagnostic: { code: error.code, message: error.message } }] });
}

function setupEnvironmentError(error, variable, value) {
    const issue = setupDirectoryProblem(variable, value, filesystemFailure(error));
    return new OperationError(issue.message, { cause: error,
        issues: [{ ...issue, diagnostic: { code: error.code, message: error.message } }] });
}

module.exports = { filesystemFailure, classifyPublicationError, setupEnvironmentError };
