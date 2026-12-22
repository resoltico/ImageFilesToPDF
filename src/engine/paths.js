"use strict";
const path = require("node:path");
const fs = require("node:fs");
const process = require("node:process");
const { platform } = process;
const { classifyInput } = require("../core/input-items.js");
const { outputNameForSeparate } = require("../core/naming.js");
const { isDriveAbsolute, ordinaryWindowsPath, windowsToolPath, windowsOutputName } = require("./path-syntax.js");
const { PathRefusal, PATH_PROBLEM } = require("../core/path-refusal.js");
const { selectionRefusal } = require("../core/selection-policy.js");
const { nativePathProblem } = require("./filesystem-failure.js");
const { utf8Length } = require("../core/utf8.js");

const WINDOWS = platform === "win32";
const filenameLength = WINDOWS ? (name) => name.length : utf8Length;

function absoluteSpelling(text) {
    const invalid = WINDOWS && ordinaryWindowsPath(text);
    if (invalid) { throw new PathRefusal(invalid.problem, undefined, invalid.component); }
    const native = WINDOWS ? text.replace(/\\/gu, "/") : text;
    const rooted = WINDOWS ? isDriveAbsolute(native) : native.startsWith("/");
    if (rooted) { return native; }
    return `${WINDOWS ? process.cwd().replace(/\\/gu, "/") : process.cwd()}/${native}`;
}

function physicalDirectory(directory) {
    // macOS realpath can collapse a file followed by "..". stat checks the actual traversal.
    if (!fs.statSync(directory).isDirectory()) { throw new PathRefusal(PATH_PROBLEM.notDirectory, undefined, directory); }
    return fs.realpathSync.native(directory);
}

function firstDirectoryProblem(directory) {
    const { root } = path.parse(directory);
    const parts = [root, ...directory.slice(root.length).split("/").filter(Boolean)];
    let prefix = "";
    for (const component of parts) {
        prefix += !prefix || prefix.endsWith("/") ? component : `/${component}`;
        try {
            if (!fs.statSync(prefix).isDirectory()) { return new PathRefusal(PATH_PROBLEM.notDirectory, undefined, prefix); }
        }
        catch (error) {
            if (nativePathProblem(error) === PATH_PROBLEM.missing) { return new PathRefusal(PATH_PROBLEM.missing, error, prefix); }
            throw error;
        }
    }
    return null;
}

function directoryProblem(error, parent) {
    const problem = nativePathProblem(error);
    if (!problem) { return error; }
    if (problem === PATH_PROBLEM.missing || problem === PATH_PROBLEM.notDirectory) {
        return firstDirectoryProblem(parent) ?? new PathRefusal(problem, error, parent);
    }
    return new PathRefusal(problem, error);
}

function resolveNative(text, directory = false) {
    const absolute = absoluteSpelling(text);
    if (WINDOWS && !isDriveAbsolute(absolute)) {
        const { problem, component } = ordinaryWindowsPath(absolute) ?? { problem: PATH_PROBLEM.syntax };
        throw new PathRefusal(problem, undefined, component);
    }
    const { root } = path.parse(absolute);
    const trimmed = root + absolute.slice(root.length).replace(/\/+$/u, "");
    const leaf = path.basename(trimmed);
    const complete = directory || trimmed === root || leaf === "." || leaf === "..";
    const directoryPath = complete ? trimmed : path.dirname(trimmed);
    const parent = WINDOWS ? directoryPath.replace(/\\/gu, "/") : directoryPath;
    try {
        const observed = complete ? physicalDirectory(parent) : path.join(physicalDirectory(parent), leaf);
        const resolved = WINDOWS ? observed.replace(/\\/gu, "/") : observed;
        if (WINDOWS && !isDriveAbsolute(resolved)) {
            const { problem, component } = ordinaryWindowsPath(resolved) ?? { problem: PATH_PROBLEM.syntax };
            throw new PathRefusal(problem, undefined, component);
        }
        const trailing = /\/(?:\.{1,2})?$/u.test(absolute);
        return trailing && !resolved.endsWith("/") ? `${resolved}/` : resolved;
    } catch (error) { throw directoryProblem(error, parent); }
}

function resolvedPath(value, verifiedText, kind) {
    const item = classifyInput(value, WINDOWS, verifiedText);
    if (!item.path) {
        const problem = { "invalid-path-characters": PATH_PROBLEM.invalidCharacters,
            "file-url-qualifier": PATH_PROBLEM.fileUrlQualifier,
            [PATH_PROBLEM.ambiguousColon]: PATH_PROBLEM.ambiguousColon }[item.kind] ?? PATH_PROBLEM.syntax;
        throw new PathRefusal(problem);
    }
    return resolveNative(item.path, kind === "directory");
}

function localPath(value) { return resolvedPath(value); }

function resolvedSource(value, verifiedText) {
    const item = classifyInput(value, WINDOWS, verifiedText);
    if (!item.path) {
        const name = item.kind === "ambiguous-path" ? value.replaceAll("\uFFFD", "\\u{fffd}") : value;
        return { refusal: selectionRefusal("", item.kind, name) };
    }
    try { return { path: resolveNative(item.path) }; }
    catch (error) {
        if (!(error instanceof PathRefusal)) { throw error; }
        const reasons = { missing: "not-a-path" };
        const reason = Object.hasOwn(reasons, error.problem) ? reasons[error.problem] : error.problem;
        return { refusal: selectionRefusal(item.path, reason, value, error.component) };
    }
}

function standardize(value) {
    const normalized = path.resolve(value);
    return WINDOWS ? normalized.replace(/\\/gu, "/") : normalized;
}

function toolPath(file) {
    return WINDOWS ? windowsToolPath(file) : file;
}

function outputName(record) {
    const name = outputNameForSeparate(record, filenameLength);
    return WINDOWS ? windowsOutputName(name) : name;
}

module.exports = { outputName, filenameLength, toolPath, WINDOWS, localPath, resolvedPath, resolvedSource, standardize };
