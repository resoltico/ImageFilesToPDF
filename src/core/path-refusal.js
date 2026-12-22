"use strict";

const PATH_PROBLEM = Object.freeze({
    syntax: "syntax", missing: "missing", unreadable: "unreadable", inUse: "in-use",
    link: "link", unexaminable: "unexaminable", notDirectory: "not-a-folder",
    fileUrlQualifier: "file-url-qualifier", invalidCharacters: "invalid-path-characters", notWritable: "not-writable", readOnly: "read-only"
});

class PathRefusal extends Error {
    constructor(problem, cause) {
        super(problem, { cause });
        this.problem = problem;
    }
}

module.exports = { PathRefusal, PATH_PROBLEM };
