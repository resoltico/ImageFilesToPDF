"use strict";
const { Buffer } = require("node:buffer");
const { stdout, stderr } = require("node:process");
const { reportText } = require("../core/run-report.js");
const { exitCode } = require("./exit-code.js");
const { receiptText, displayPath } = require("./receipt.js");

function write(stream, text) {
    return new Promise((resolve) => {
        // Node emits stream errors after the callback. Keep the listener for the invocation.
        // Keep stream failures local so neither prose nor a failed receipt triggers a second receipt.
        stream.on("error", () => resolve(false));
        try { stream.write(Buffer.from(text, "utf8"), (error) => resolve(!error)); }
        catch { resolve(false); }
    });
}

async function report(result, output = stdout, errors = stderr) {
    const prose = await write(errors, `${reportText(result, true, displayPath)}\n`);
    const receipt = await write(output, receiptText(result));
    if (!receipt) { await write(errors, "Standard output could not be completed.\n"); }
    return prose && receipt ? exitCode(result) : 1;
}

module.exports = { report, write };
