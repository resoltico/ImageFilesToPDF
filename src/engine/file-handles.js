"use strict";

const { IssueError, isUserCanceled } = require("../core/errors.js");
const { issuesOf, ISSUE } = require("../core/outcomes.js");
const { filesystemFailure, nativePathProblem } = require("./filesystem-failure.js");

const WRITE_FAILURES = new Set(["exists", "read-only", "no-space", "file-too-large"]);

function isFileIOError(error) {
    return !isUserCanceled(error) && Boolean(nativePathProblem(error) || WRITE_FAILURES.has(filesystemFailure(error)));
}

function workIssues(error, stage) {
    const issues = issuesOf(error, stage);
    if (!error?.issues && isFileIOError(error)) { issues[0].code = ISSUE.operation; }
    return issues;
}

async function closeHandle(handle, file, stage, primary) {
    try { await handle.close(); }
    catch (error) {
        const cleanup = issuesOf(error, "cleanup").map((issue) =>
            ({ ...issue, code: ISSUE.cleanup, diagnostic: { ...issue.diagnostic, path: file } }));
        const previous = primary ? workIssues(primary.error, stage) : [];
        const issues = [...previous, ...cleanup];
        const [issue] = issues;
        throw new IssueError(issue.message, { cause: primary?.error, issues });
    }
}

/** A file operation and its mandatory close can fail independently. */
async function useFileHandle(handle, file, stage, use) {
    let primary = null;
    let result = null;
    try { result = await use(); }
    catch (error) { primary = { error }; }
    await closeHandle(handle, file, stage, primary);
    if (primary) { throw primary.error; }
    return result;
}

module.exports = { isFileIOError, useFileHandle };
