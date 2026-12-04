"use strict";

const fs = require("node:fs");
const promises = require("node:fs/promises");
const { setTimeout: delay } = require("node:timers/promises");

const { open } = promises;
promises.open = async (file, flags, ...options) => {
    if (!/[/\\]staged-\d+\.pdf$/u.test(file) || flags !== "wx") { return open(file, flags, ...options); }
    const { IFTP_SINK_READY, IFTP_SINK_RELEASE, IFTP_SINK_FAULT } = process.env;
    if (IFTP_SINK_FAULT === "open") {
        fs.writeFileSync(IFTP_SINK_READY, "open");
        throw Object.assign(new Error("Synthetic output device refused to open."), { code: "ENOSPC" });
    }
    const handle = await open(file, flags, ...options);
    const write = handle.write.bind(handle);
    const close = handle.close.bind(handle);
    let writes = 0;
    handle.write = async (bytes, offset, length, position) => {
        if (length > 262144) { throw new Error("Unbounded PDF write."); }
        writes += 1;
        if (writes === 10) {
            fs.writeFileSync(IFTP_SINK_READY, String(length));
            if (IFTP_SINK_RELEASE) {
                while (!fs.existsSync(IFTP_SINK_RELEASE)) { await delay(5); }
            }
            if (IFTP_SINK_FAULT === "write" || IFTP_SINK_FAULT === "write-close") {
                const error = new Error("Synthetic destination device refused a write.");
                error.code = "ENOSPC";
                throw error;
            }
        }
        // Force short writes on headers so offset and stream lengths are exercised.
        return write(bytes, offset, Math.min(16384, length), position);
    };
    handle.close = async () => {
        await close();
        if (IFTP_SINK_FAULT === "close" || IFTP_SINK_FAULT === "write-close") {
            throw new Error("Synthetic close acknowledgement was lost.");
        }
    };
    return handle;
};
