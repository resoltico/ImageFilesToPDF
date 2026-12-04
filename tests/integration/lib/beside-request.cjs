"use strict";

// These fixtures exercise the explicit opt-in to automatic placement and partial input.
const fs = require("node:fs");
const { fileURLToPath } = require("node:url");

function besideRequest(file, inputs) {
    const path = file.startsWith("file:") ? fileURLToPath(file) : file;
    const { timestamp, mode, ...settings } = JSON.parse(fs.readFileSync(path, "utf8"));
    return JSON.stringify({
        schemaVersion: 2, contract: "image-files-to-pdf/request/destination", inputs, destination: { kind: "beside-sources", mode,
            ...(mode === "combined" && timestamp !== undefined ? { timestamp } : {}) }, recursive: true, allowPartial: true,
        settings: { imageMetadata: "preserve", ...settings }
    });
}

module.exports = { besideRequest };

if (require.main === module) {
    const [, , settings, ...inputs] = process.argv;
    process.stdout.write(besideRequest(settings, inputs));
}
