"use strict";

const fs = require("node:fs");
const { dirname } = require("../core/paths.js");
const { message } = require("../core/messages.js");
const { OperationError, isUserCanceled } = require("../core/errors.js");
const { copyForPublication, identity, BIGINT } = require("./filesystem.js");
const { filesystemFailure } = require("./filesystem-failure.js");

// eslint-disable-next-line no-bitwise -- These flags are independent.
const CLAIM_FLAGS = fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | (fs.constants.O_NOFOLLOW ?? 0);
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
        const held = await output.stat(BIGINT);
        const id = held.isFile() ? identity(held) : "";
        const entry = observed(path);
        if (unchanged() && id && entry?.isFile() && identity(entry) === id) { fs.unlinkSync(path); }
    } finally { await output.close(); }
}

function verifiedCopy(claimed, size) {
    if (claimed?.identity && claimed.size === size) { return claimed; }
    throw new OperationError(message("publishedPdfIdentityUnverified"));
}

async function heldFacts(output) {
    const stat = await output.stat(BIGINT);
    return stat.isFile() ? { identity: identity(stat), size: Number(stat.size) } : null;
}

function exclusiveCreateClaim(directoryIdentity, actualPath) {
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
            checkpoint();
            output = await fs.promises.open(to, CLAIM_FLAGS, DELIVERABLE_MODE);
            if (!unchanged()) { throw new OperationError(message("publishedPdfIdentityUnverified")); }
            await copyForPublication(from, output, expected, checkpoint);
            const claimed = verifiedCopy(await heldFacts(output), expected.size);
            actual = actualPath(to, claimed, directory);
            await output.close();
            return { state: "created", strategy: "exclusive-create", claimed, actual };
        } catch (error) {
            if (output) { await cleanOwned(output, { path: actual, unchanged }); }
            return failedClaim(error, output, to);
        }
    };
}

module.exports = { exclusiveCreateClaim };
