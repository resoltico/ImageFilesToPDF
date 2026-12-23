"use strict";
const fs = require("node:fs");
const { basename } = require("node:path");
const childProcess = require("node:child_process");
const { spawn } = childProcess;

childProcess.spawn = (executable, args, options) => {
    if (executable === process.execPath && options.stdio?.includes("ipc") && args[0] === "-e") {
        // Install the fixture in the host explicitly; production does not forward Node preloads.
        return spawn(executable, ["--require", __filename, ...args], { ...options, env: {
            ...options.env, IFTP_TEST_WITNESS: process.env.IFTP_TEST_WITNESS
        } });
    }
    if (basename(executable).toLowerCase() !== "vipsheader.exe" || args[0] !== "-f" || args[1] !== "width") {
        return spawn(executable, args, options);
    }
    fs.appendFileSync(process.env.IFTP_TEST_WITNESS, `${args[2]}\n`);
    return spawn(process.execPath, ["-e", 'process.stderr.write("header read unavailable\\n"); process.exitCode = 1;'], options);
};
