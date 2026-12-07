"use strict";

const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

function temporaryDirectory(prefix) {
    const root = process.env.IFTP_TEST_TMPDIR;
    if (!root || !path.isAbsolute(root) || fs.realpathSync(root) !== fs.realpathSync(os.tmpdir())) {
        throw new Error("Run unit and mutation tests through their owned test gates.");
    }
    return fs.mkdtempDisposableSync(path.join(root, prefix));
}

module.exports = { temporaryDirectory };
