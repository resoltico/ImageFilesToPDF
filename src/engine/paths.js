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

const WINDOWS = platform === "win32";
const NATIVE_PATH_PROBLEMS = Object.freeze({
    ENOENT: PATH_PROBLEM.missing, ENOTDIR: PATH_PROBLEM.unexaminable, ELOOP: PATH_PROBLEM.link,
    ENAMETOOLONG: PATH_PROBLEM.unexaminable, EACCES: PATH_PROBLEM.unreadable, EPERM: PATH_PROBLEM.unreadable,
    EIO: PATH_PROBLEM.unexaminable
});

function nativePathProblem(error) {
    return Object.hasOwn(NATIVE_PATH_PROBLEMS, error?.code) ? NATIVE_PATH_PROBLEMS[error.code] : undefined;
}

function absoluteSpelling(text) {
    if (WINDOWS && !ordinaryWindowsPath(text)) { throw new PathRefusal(PATH_PROBLEM.syntax); }
    const native = WINDOWS ? text.replace(/\\/gu, "/") : text;
    const rooted = WINDOWS ? isDriveAbsolute(native) : native.startsWith("/");
    if (rooted) { return native; }
    return `${WINDOWS ? process.cwd().replace(/\\/gu, "/") : process.cwd()}/${native}`;
}

function physicalDirectory(directory) {
    // macOS realpath can collapse a file followed by "..". stat checks the actual traversal.
    if (!fs.statSync(directory).isDirectory()) { throw new PathRefusal(PATH_PROBLEM.notDirectory); }
    return fs.realpathSync.native(directory);
}

function resolveNative(text, directory = false) {
    const absolute = absoluteSpelling(text);
    if (WINDOWS && !isDriveAbsolute(absolute)) { throw new PathRefusal(PATH_PROBLEM.syntax); }
    const { root } = path.parse(absolute);
    const trimmed = root + absolute.slice(root.length).replace(/\/+$/u, "");
    const leaf = path.basename(trimmed);
    const complete = directory || trimmed === root || leaf === "." || leaf === "..";
    try {
        const observed = complete ? physicalDirectory(trimmed) : path.join(physicalDirectory(path.dirname(trimmed)), leaf);
        const resolved = WINDOWS ? observed.replace(/\\/gu, "/") : observed;
        if (WINDOWS && !isDriveAbsolute(resolved)) { throw new PathRefusal(PATH_PROBLEM.syntax); }
        const trailing = /\/(?:\.{1,2})?$/u.test(absolute);
        return trailing && !resolved.endsWith("/") ? `${resolved}/` : resolved;
    } catch (error) {
        const problem = error.code === "ENOTDIR" ? PATH_PROBLEM.notDirectory : nativePathProblem(error);
        if (!problem) { throw error; }
        throw new PathRefusal(problem, error);
    }
}

function resolvedPath(value, verifiedText, kind) {
    const item = classifyInput(value, WINDOWS, verifiedText);
    if (!item.path) {
        const problem = { "invalid-path-characters": PATH_PROBLEM.invalidCharacters,
            "file-url-qualifier": PATH_PROBLEM.fileUrlQualifier }[item.kind] ?? PATH_PROBLEM.syntax;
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
        const reasons = { syntax: "not-a-path", missing: "not-a-path", "not-a-folder": "unexaminable" };
        const reason = Object.hasOwn(reasons, error.problem) ? reasons[error.problem] : error.problem;
        return { refusal: selectionRefusal(item.path, reason, value) };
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
    const name = outputNameForSeparate(record);
    return WINDOWS ? windowsOutputName(name) : name;
}

module.exports = { nativePathProblem, outputName, toolPath, WINDOWS, localPath, resolvedPath, resolvedSource, standardize };
