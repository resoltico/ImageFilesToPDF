"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { PathRefusal, PATH_PROBLEM } = require("../core/path-refusal.js");
const { filesystemFailure, nativePathProblem, setupDirectoryError } = require("./filesystem-failure.js");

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

function observeSetupDirectory(value) {
    const absolute = path.resolve(value);
    try {
        const observed = firstDirectoryProblem(path.sep === "\\" ? absolute.replaceAll("\\", "/") : absolute);
        return observed && { problem: observed.problem, component: path.normalize(observed.component) };
    } catch {
        // A failed observation leaves the actual setup failure in charge.
        return null;
    }
}

function setupEnvironmentError(error, variable, value) {
    const kind = filesystemFailure(error);
    if (kind === "missing" || kind === "not-a-folder") {
        const observed = observeSetupDirectory(value);
        if (observed?.problem === PATH_PROBLEM.notDirectory) {
            return setupDirectoryError(error, variable, observed.component, "not-a-folder");
        }
        if (kind === "missing" && observed?.problem === PATH_PROBLEM.missing &&
            observed.component === path.parse(observed.component).root) {
            return setupDirectoryError(error, variable, observed.component, kind);
        }
    }
    return setupDirectoryError(error, variable, value, kind);
}

module.exports = { firstDirectoryProblem, observeSetupDirectory, setupEnvironmentError };
