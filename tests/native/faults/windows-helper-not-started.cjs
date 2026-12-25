"use strict";
const childProcess = require("node:child_process");
const { basename } = require("node:path");
const { spawn } = childProcess;

childProcess.spawn = (executable, ...args) => {
    if (basename(executable).toLowerCase() === "powershell.exe") {
        throw new Error(`Injected helper startup failure in ${process.env.IFTP_TEST_WITNESS}.`);
    }
    return spawn(executable, ...args);
};
