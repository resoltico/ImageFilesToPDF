"use strict";

const path = require("node:path");
const { Buffer } = require("node:buffer");
const { classifyInput } = require("../core/input-items.js");
const { compareText } = require("../core/ordering.js");
const { selectionRefusal } = require("../core/selection-policy.js");
const { PathRefusal, PATH_PROBLEM } = require("../core/path-refusal.js");
const { ordinaryWindowsPath } = require("../engine/path-syntax.js");
const { resolvedPath, resolvedSource } = require("../engine/paths.js");
const { windowsPlatformProblem } = require("../core/setup.js");
const { isUserCanceled } = require("../core/errors.js");

const WILDCARD = /[*?]/u;

function matcher(pattern) {
    const tokens = [...pattern].map((character) => WILDCARD.test(character) ? character : new RegExp(RegExp.escape(character), "iu"));
    return (name) => {
        const characters = [...name];
        let index = 0, restart = 0, star = -1, token = 0;
        // A star consumes another character only if the suffix tried so far cannot match.
        while (index < characters.length) {
            const current = tokens[token];
            if (current === "*") { star = token; token += 1; restart = index; }
            else if (current === "?" || current?.test(characters[index])) { index += 1; token += 1; }
            else if (star < 0) { return false; }
            else { token = star + 1; restart += 1; index = restart; }
        }
        return tokens.slice(token).every((part) => part === "*");
    };
}

function refusal(value, code, component) {
    return { refusal: selectionRefusal(value, code, value, component) };
}

function patternMatch(folder, name) {
    if (name.isWellFormed()) { return resolvedSource(path.win32.join(folder, name), true); }
    // libuv exposes an isolated UTF-16 surrogate in a directory name as
    // its three-byte WTF-8 sequence. Avoid encoding it as a different name.
    const bytes = name.split(/(?<surrogate>[\uD800-\uDFFF])/u).map((part) => {
        if (part.isWellFormed()) { return Buffer.from(part); }
        const surrogateStart = 0xD800;
        const lastByte = 0x80, leadingByte = 0xED, middleByte = 0xA0;
        const offset = part.charCodeAt(0) - surrogateStart;
        const payloadRange = 64;
        return Buffer.from([leadingByte, middleByte + Math.floor(offset / payloadRange), lastByte + offset % payloadRange]);
    });
    return { refusal: selectionRefusal(folder, "unrepresentable-name", `0x${Buffer.concat(bytes).toString("hex")}`) };
}

function matchedOperands(value, folder, pattern, listing) {
    if (listing.kind === "network") { return [refusal(value, "network-path", folder)]; }
    if (listing.kind === "too-large") { return [refusal(value, "folder-too-large")]; }
    if (listing.kind) { return [refusal(value, listing.kind === PATH_PROBLEM.missing ? "not-a-path" : listing.kind, folder)]; }
    const match = matcher(pattern);
    const names = listing.filter(({ hidden, name }) => !hidden && !name.startsWith(".") && match(name))
        .map(({ name }) => name).sort(compareText);
    return names.length > 0 ? names.map((name) => patternMatch(folder, name)) : [refusal(value, "wildcard-no-match")];
}

async function expand(value, entries) {
    if (!WILDCARD.test(value) || classifyInput(value, true).kind !== "path") { return [value]; }
    const { problem, component } = ordinaryWindowsPath(value, true) ?? {};
    if (["device-namespace", "network-path", "drive-relative", "root-relative"].includes(problem)) { return [value]; }
    const { dir, base } = path.win32.parse(value);
    if (WILDCARD.test(dir) || /[/\\]$/u.test(value)) { return [refusal(value, "wildcard-folder")]; }
    if (!WILDCARD.test(base)) { return [value]; }
    if (problem) { return [refusal(value, problem, component)]; }
    try {
        const folder = resolvedPath(dir || ".", false, "directory");
        return matchedOperands(value, folder, base, await entries(folder));
    } catch (error) {
        if (!(error instanceof PathRefusal)) { throw error; }
        return [refusal(value, error.problem === PATH_PROBLEM.missing ? "not-a-path" : error.problem, error.component)];
    }
}

async function windowsOperands(values, windows) {
    const listings = new Map();
    function entries(folder) {
        if (!listings.has(folder)) {
            const read = windows.local(folder).then((local) => local ? windows.entries(folder) : { kind: "network" });
            listings.set(folder, read.catch((error) => {
                if (error.issues?.length || isUserCanceled(error)) { throw error; }
                throw windowsPlatformProblem(error.diagnostic ?? { message: error.message });
            }));
        }
        return listings.get(folder);
    }
    const items = [];
    for (const value of values) {
        for (const item of await expand(value, entries)) { items.push(item); }
    }
    return items;
}

module.exports = { windowsOperands };
