"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { issueMessage } = require("../core/messages.js");
const { FAILURES } = require("../core/filesystem-failure.js");
const { OperationError } = require("../core/errors.js");
const { setupDirectoryProblem } = require("../core/setup.js");
const { PathRefusal, PATH_PROBLEM } = require("../core/path-refusal.js");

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

function firstDirectoryProblem(directory) {
    const { root } = path.parse(directory);
    const parts = [root, ...directory.slice(root.length).split("/").filter(Boolean)];
    let prefix = "";
    for (const component of parts) {
        prefix += !prefix || prefix.endsWith("/") ? component : `/${component}`;
        try {
            if (!fs.statSync(prefix).isDirectory()) { return new PathRefusal(PATH_PROBLEM.notDirectory, undefined, prefix); }
        } catch (error) {
            if (nativePathProblem(error) === PATH_PROBLEM.missing) { return new PathRefusal(PATH_PROBLEM.missing, error, prefix); }
            throw error;
        }
    }
    return null;
}

function blockingDirectoryComponent(value) {
    const absolute = path.resolve(value);
    try {
        const observed = firstDirectoryProblem(path.sep === "\\" ? absolute.replaceAll("\\", "/") : absolute);
        return observed?.problem === PATH_PROBLEM.notDirectory ? path.normalize(observed.component) : null;
    } catch {
        // A failed observation leaves the actual setup failure in charge.
        return null;
    }
}

function classifyPublicationError(error) {
    const problem = filesystemFailure(error);
    if (!Object.hasOwn(FAILURES, problem)) { return error; }
    const issue = issueMessage("publication", "publication", FAILURES[problem], { filesystem: problem });
    return new OperationError(issue.message, { cause: error,
        issues: [{ ...issue, diagnostic: { code: error.code, message: error.message } }] });
}

function setupDirectoryError(error, variable, value, kind) {
    const issue = setupDirectoryProblem(variable, value, kind);
    return new OperationError(issue.message, { cause: error,
        issues: [{ ...issue, diagnostic: { code: error.code, message: error.message } }] });
}

function setupEnvironmentError(error, variable, value) {
    const kind = filesystemFailure(error);
    const blocker = ["missing", "not-a-folder"].includes(kind) ? blockingDirectoryComponent(value) : null;
    return setupDirectoryError(error, variable, blocker ?? value, blocker ? "not-a-folder" : kind);
}

module.exports = { filesystemFailure, nativePathProblem, firstDirectoryProblem, blockingDirectoryComponent,
    classifyPublicationError, setupDirectoryError, setupEnvironmentError };
