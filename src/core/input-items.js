"use strict";
const { PATH_PROBLEM } = require("./path-refusal.js");

const FILE_SCHEME = /^file:/iu;
const FILE_URL = /^file:\/\/(?<authority>[^/?#\\]*)(?<path>.*)/isu;
const SCHEME = /^[A-Za-z][A-Za-z\d+.-]*:/u;
const DRIVE = /^[A-Za-z]:/u;
const OPAQUE_URI_PAYLOAD = Object.freeze({ "data:": /,/u, "mailto:": /[@?]/u });
const STREAM_TYPE = /:\$DATA$/iu;
const URL_DRIVE = /^\/[A-Za-z]:\//u;
const BAD_FILE_URL = /[\\\r\n]|%2f/iu;
const BAD_WINDOWS_FILE_URL = /%5c/iu;
// eslint-disable-next-line no-control-regex -- NUL cannot appear in a pathname.
const UNTRANSPORTABLE = /[\u0000\uD800-\uDFFF]/u;
const INVALID_LOCAL_PATH = Object.freeze({ kind: "syntax" });
const INVALID_CHARACTERS = Object.freeze({ kind: "invalid-path-characters" });
const REMOTE_URL = Object.freeze({ kind: "remote-url" });
const FILE_URL_QUALIFIER = Object.freeze({ kind: "file-url-qualifier" });
const AMBIGUOUS_COLON_PATH = Object.freeze({ kind: PATH_PROBLEM.ambiguousColon });

function fileUrl(match, windows) {
    const { authority, path } = match.groups;
    if (authority !== "" && authority.toLowerCase() !== "localhost") { return REMOTE_URL; }
    if (/[?#]/u.test(path)) { return FILE_URL_QUALIFIER; }
    if (!path.startsWith("/") || BAD_FILE_URL.test(path) || (windows && BAD_WINDOWS_FILE_URL.test(path))) { return INVALID_LOCAL_PATH; }
    try {
        const decoded = decodeURIComponent(path);
        if (UNTRANSPORTABLE.test(decoded)) { return INVALID_CHARACTERS; }
        if (windows && !URL_DRIVE.test(decoded)) { return INVALID_LOCAL_PATH; }
        return { kind: "file-url", path: windows ? decoded.slice(1) : decoded };
    } catch {
        return INVALID_LOCAL_PATH;
    }
}

function typedStream(payload, authority, opaque) {
    return !authority && STREAM_TYPE.test(payload) && !opaque?.test(payload);
}

/** Classifies a raw input item without resolving a working directory or consulting the filesystem. */
function classifyInput(value, windows = false, verifiedText = false) {
    if (typeof value !== "string" || value === "") { return INVALID_LOCAL_PATH; }
    if (UNTRANSPORTABLE.test(value)) { return INVALID_CHARACTERS; }
    if (!verifiedText && value.includes("\uFFFD")) { return { kind: "ambiguous-path" }; }
    const scheme = SCHEME.exec(value)?.[0];
    if (!scheme || (windows && DRIVE.test(value))) { return { kind: "path", path: value }; }
    const payload = value.slice(scheme.length);
    const authority = payload.startsWith("//");
    const opaque = OPAQUE_URI_PAYLOAD[scheme.toLowerCase()];
    if (windows && typedStream(payload, authority, opaque)) { return { kind: "path", path: value }; }
    if (FILE_SCHEME.test(value)) {
        const match = FILE_URL.exec(value);
        return match ? fileUrl(match, windows) : INVALID_LOCAL_PATH;
    }
    if (!windows || authority || opaque) { return REMOTE_URL; }
    if (scheme.includes(".")) { return { kind: "path", path: value }; }
    // Neither URI syntax nor Windows path syntax alone determines the intent.
    return AMBIGUOUS_COLON_PATH;
}

module.exports = { classifyInput };
