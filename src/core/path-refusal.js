"use strict";

const PATH_PROBLEM = Object.freeze({
    syntax: "syntax", missing: "missing", unreadable: "unreadable",
    link: "link", unexaminable: "unexaminable"
});

class PathRefusal extends Error {
    constructor(problem, cause) {
        super(problem, { cause });
        this.problem = problem;
    }
}

module.exports = { PathRefusal, PATH_PROBLEM };
