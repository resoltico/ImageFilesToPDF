"use strict";

const { execFileSync } = require("node:child_process");
const path = require("node:path");

function denyDirectoryRight(directory, right, cleanup) {
    const user = execFileSync(path.join(process.env.SystemRoot, "System32/whoami.exe"), ["/user", "/fo", "csv", "/nh"], { encoding: "utf8" });
    const [sid] = /S-1-[\d-]+/u.exec(user);
    execFileSync("icacls.exe", [directory, "/deny", `*${sid}:(${right})`]);
    cleanup.push(() => execFileSync("icacls.exe", [directory, "/remove:d", `*${sid}`]));
}

module.exports = { denyDirectoryRight };
