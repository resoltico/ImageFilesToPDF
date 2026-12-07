"use strict";

const fs = require("node:fs");
const { dirname } = require("../core/paths.js");
const { message } = require("../core/messages.js");
const { OperationError, isUserCanceled } = require("../core/errors.js");
const { copyForPublication } = require("./file-access.js");
const { identity, BIGINT, pdfEntryFacts } = require("./filesystem.js");
const { filesystemFailure } = require("./filesystem-failure.js");

// eslint-disable-next-line no-bitwise -- These flags are independent.
const CLAIM_FLAGS = fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_NOFOLLOW;
const DELIVERABLE_MODE = 0o666;

function observed(file) { return fs.lstatSync(file, { ...BIGINT, throwIfNoEntry: false }); }

function failedClaim(error, owned, name) {
    if (isUserCanceled(error)) { throw error; }
    const filesystem = filesystemFailure(error);
    const state = error.code === "EEXIST" && !owned && observed(name) ? "exists"
        : { unsupported: "unsupported", denied: "denied", "no-space": "denied", "read-only": "denied", missing: "denied" }[filesystem] ?? "unknown";
    return { state, filesystem, diagnostic: { code: error.code, message: error.message } };
}

async function cleanOwned(output, { path, unchanged }) {
    try {
        // FAT can assign a different file ID when the first data blocks are allocated.
        if (!unchanged()) { return; }
        const id = identity(await output.stat(BIGINT));
        const entry = observed(path);
        if (id && entry && identity(entry) === id) { fs.unlinkSync(path); }
    } finally { await output.close(); }
}

async function verifiedCopy(output, size) {
    const claimed = pdfEntryFacts(await output.stat(BIGINT));
    if (claimed.identity && claimed.size === size) { return claimed; }
    throw new OperationError(message("publishedPdfIdentityUnverified"));
}

function exclusiveCreateClaim(directoryIdentity, actualPath, volumeForDirectory) {
    return async (from, to, { expected, checkpoint, expectedParent }) => {
        const folder = dirname(to);
        const directory = directoryIdentity(folder);
        const unchanged = () => directory === directoryIdentity(folder);
        if (expectedParent && directory !== expectedParent) {
            throw new OperationError(message("destinationChanged", { path: folder }));
        }
        let output = null;
        let actual = to;
        try {
            const volumeUUID = volumeForDirectory ? await volumeForDirectory(folder) : null;
            checkpoint();
            if (volumeForDirectory && !unchanged()) { throw new OperationError(message("destinationChanged", { path: folder })); }
            output = await fs.promises.open(to, CLAIM_FLAGS, DELIVERABLE_MODE);
            if (!unchanged()) { throw new OperationError(message("publishedPdfIdentityUnverified")); }
            await copyForPublication(from, output, expected, checkpoint);
            const claimed = await verifiedCopy(output, expected.size);
            actual = actualPath(to, claimed, directory);
            await output.close();
            return { state: "created", strategy: "exclusive-create", claimed, actual, ...(volumeUUID && claimed.entryIdentity ? { volumeUUID } : {}) };
        } catch (error) {
            if (output) { await cleanOwned(output, { path: actual, unchanged }); }
            return failedClaim(error, output, to);
        }
    };
}

module.exports = { exclusiveCreateClaim };
