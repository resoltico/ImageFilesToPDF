"use strict";

const assert = require("node:assert/strict");

function setupRefusal(filesystem, nativeCode) {
    const variable = process.platform === "linux" ? "XDG_STATE_HOME" : "HOME";
    return (error) => {
        const [issue] = error.issues;
        assert.equal(issue.code, "setup-directory");
        assert.equal(issue.stage, "setup");
        assert.deepEqual(issue.params, { variable, path: process.env[variable], filesystem });
        assert.equal(issue.diagnostic.code, nativeCode);
        return true;
    };
}

module.exports = { setupRefusal };
