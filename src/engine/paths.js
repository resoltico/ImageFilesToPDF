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

const MAC_SYSTEM_ALIASES = new Map([["/tmp", "/private/tmp"], ["/var", "/private/var"]]);

function nativeDirectory(directory) {
    const stats = fs.lstatSync(directory);
    if (stats.isDirectory()) { return; }
    const alias = platform === "darwin" && MAC_SYSTEM_ALIASES.get(directory);
    if (alias && stats.isSymbolicLink() && fs.realpathSync.native(directory) === alias) { return; }
    throw new PathRefusal(stats.isSymbolicLink() ? PATH_PROBLEM.link : PATH_PROBLEM.unexaminable);
}

function walkPath(text) {
    const native = WINDOWS ? text.replace(/\\/gu, "/") : text;
    const rooted = WINDOWS ? isDriveAbsolute(native) : native.startsWith("/");
    const absolute = rooted ? native : `${WINDOWS ? process.cwd().replace(/\\/gu, "/") : process.cwd()}/${native}`;
    const { root } = path.parse(absolute);
    const stack = [];
    const traversed = [];
    for (const part of absolute.slice(root.length).split("/").filter(Boolean)) {
        if (part === "." || part === "..") {
            const preceding = root + stack.join("/");
            traversed.push(preceding);
            if (part === "..") {
                stack.pop();
                if (platform === "darwin" && MAC_SYSTEM_ALIASES.has(preceding)) {
                    stack.push(path.basename(path.dirname(MAC_SYSTEM_ALIASES.get(preceding))));
                }
            }
        } else { stack.push(part); }
    }
    return { absolute: root + stack.join("/"), traversed };
}
function pathObservation(text) {
    if (WINDOWS && !ordinaryWindowsPath(text)) { throw new PathRefusal(PATH_PROBLEM.syntax); }
    const { absolute, traversed } = walkPath(text);
    if (WINDOWS && !isDriveAbsolute(absolute)) { throw new PathRefusal(PATH_PROBLEM.syntax); }
    const slash = WINDOWS ? /[/\\](?:\.{1,2})?$/u : /\/(?:\.{1,2})?$/u;
    return { absolute: slash.test(text) && !absolute.endsWith("/") ? `${absolute}/` : absolute, traversed };
}

function checkTraversals(traversed) {
    for (const directory of traversed) {
        const { root } = path.parse(directory);
        nativeDirectory(root);
        let prefix = root;
        for (const part of directory.slice(root.length).split("/").filter(Boolean)) {
            prefix = `${prefix.endsWith("/") ? prefix : `${prefix}/`}${part}`;
            nativeDirectory(prefix);
        }
    }
}

function verifyTraversals(traversed) {
    try { checkTraversals(traversed); }
    catch (error) {
        const problem = nativePathProblem(error);
        if (!problem) { throw error; }
        throw new PathRefusal(problem, error);
    }
}

async function verifiedPath({ absolute, traversed }, inspect) {
    verifyTraversals(traversed);
    for (const directory of traversed) {
        const alias = platform === "darwin" && MAC_SYSTEM_ALIASES.get(directory);
        const { kind, identity } = await inspect(alias || directory);
        if (kind !== "directory" || !identity) {
            const problems = { missing: PATH_PROBLEM.missing, link: PATH_PROBLEM.link, unreadable: PATH_PROBLEM.unreadable };
            throw new PathRefusal(Object.hasOwn(problems, kind) ? problems[kind] : PATH_PROBLEM.unexaminable);
        }
    }
    return absolute;
}

function localPath(value, verifiedText) {
    const item = classifyInput(value, WINDOWS, verifiedText);
    if (!item.path) { throw new PathRefusal(PATH_PROBLEM.syntax); }
    const observation = pathObservation(item.path);
    verifyTraversals(observation.traversed);
    return observation.absolute;
}

function resolvedPath(value, verifiedText, inspect) {
    const item = classifyInput(value, WINDOWS, verifiedText);
    if (!item.path) { throw new PathRefusal(PATH_PROBLEM.syntax); }
    return verifiedPath(pathObservation(item.path), inspect);
}

async function resolvedSource(value, verifiedText, inspect) {
    const item = classifyInput(value, WINDOWS, verifiedText);
    if (!item.path) {
        const name = item.kind === "ambiguous-path" ? value.replaceAll("\uFFFD", "\\u{fffd}") : value;
        return { refusal: selectionRefusal("", item.kind, name) };
    }
    try { return { path: await verifiedPath(pathObservation(item.path), inspect) }; }
    catch (error) {
        if (!(error instanceof PathRefusal)) { throw error; }
        const reasons = { syntax: "not-a-path", missing: "not-a-path" };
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

module.exports = { MAC_SYSTEM_ALIASES, nativePathProblem, outputName, toolPath, WINDOWS, localPath, resolvedPath, resolvedSource, standardize };
