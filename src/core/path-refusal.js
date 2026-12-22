"use strict";

const PATH_PROBLEM = Object.freeze({
    syntax: "syntax", missing: "missing", unreadable: "unreadable", inUse: "in-use",
    link: "link", unexaminable: "unexaminable", notDirectory: "not-a-folder",
    fileUrlQualifier: "file-url-qualifier", invalidCharacters: "invalid-path-characters", notWritable: "not-writable", readOnly: "read-only",
    nameTooLong: "name-too-long", ambiguousColon: "ambiguous-colon-path"
});

const PATH_COMPONENT_MESSAGES = Object.freeze({
    "reserved-device-name": "pathReservedDevice", "forbidden-character": "pathForbiddenCharacter",
    "trailing-dot-or-space": "pathTrailingDotOrSpace", "alternate-stream": "pathAlternateStream",
    "network-path": "pathNetwork", "device-namespace": "pathDeviceNamespace", "drive-relative": "pathDriveRelative",
    "root-relative": "pathRootRelative", [PATH_PROBLEM.nameTooLong]: "pathNameTooLong",
    [PATH_PROBLEM.ambiguousColon]: "pathAmbiguousColon"
});

class PathRefusal extends Error {
    constructor(problem, cause, component) {
        super(problem, { cause });
        this.problem = problem;
        if (component !== undefined) { this.component = component; }
    }
}

module.exports = { PathRefusal, PATH_PROBLEM, PATH_COMPONENT_MESSAGES };
