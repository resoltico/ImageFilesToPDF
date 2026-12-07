"use strict";

const fs = require("node:fs");
const { message } = require("../core/messages.js");
const { OperationError } = require("../core/errors.js");
const { changedSourceIssue } = require("../core/source-policy.js");
const { BIGINT, entryIdentity, entryVersion, identity, sameFile } = require("./path-observation.js");
const { copyHandle } = require("./file-copy.js");
const { isFileIOError, useFileHandle } = require("./file-handles.js");
const { filesystemFailure } = require("./filesystem-failure.js");

const PRIVATE_FILE_MODE = 0o600;

function changedSource(file) {
    const issue = changedSourceIssue(file);
    return new OperationError(message("fileIssue", { path: file, reason: issue.message }), { issues: [issue] });
}

function fileFacts(stats) {
    const id = stats?.isFile() ? identity(stats) : "";
    if (!id) { throw new OperationError(message("sourceIdentityUnverified")); }
    return { identity: id, size: String(stats.size), version: entryVersion(stats) };
}
class StagingCopyRefused extends Error {}

async function stagingWrite(operation) {
    try { return await operation(); }
    catch (error) {
        if (error?.code !== "EEXIST" && (isFileIOError(error) || filesystemFailure(error))) {
            throw new StagingCopyRefused(error.message, { cause: error });
        }
        throw error;
    }
}

async function copyExclusive(input, destination, size, { stage, checkpoint }) {
    const open = () => fs.promises.open(destination, "wx", PRIVATE_FILE_MODE);
    const staging = stage === "publication";
    const output = await (staging ? stagingWrite(open) : open());
    return useFileHandle(output, destination, stage, async () => {
        const writer = staging ? {
            write: (...args) => stagingWrite(() => output.write(...args)),
            stat: (options) => output.stat(options)
        } : output;
        const { prefix, stats } = await copyHandle(input, writer, Number(size), checkpoint);
        const observed = { identity: fileFacts(stats).identity, size: Number(stats.size) };
        return { prefix, output: staging ? { ...observed, entryIdentity: entryIdentity(stats) } : observed };
    });
}
async function withObservedHandle({ file, facts, describe, stage }, use) {
    const before = await facts(file);
    // eslint-disable-next-line no-bitwise -- These are independent native open flags.
    const flags = fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0) | (fs.constants.O_NONBLOCK ?? 0);
    const input = await fs.promises.open(file, flags);
    return useFileHandle(input, file, stage, async () => {
        const stats = await input.stat(BIGINT);
        const opened = describe(stats);
        if (!sameFile(before, opened) || !sameFile(opened, await facts(file))) { throw changedSource(file); }
        const result = await use(input, opened, stats);
        if (!sameFile(opened, describe(await input.stat(BIGINT))) || !sameFile(opened, await facts(file))) { throw changedSource(file); }
        return result;
    });
}
function withVerifiedFile(file, facts, stage, use) {
    return withObservedHandle({ file, facts, describe: fileFacts, stage }, use);
}
function privateFacts(file) { return fileFacts(fs.lstatSync(file, BIGINT)); }

async function copyPrivate(file, destination, checkpoint) {
    try {
        const result = await withVerifiedFile(file, privateFacts, "publication", (input, opened) =>
            copyExclusive(input, destination, opened.size, { stage: "publication", checkpoint }));
        return result.output;
    } catch (error) {
        // Mandatory close failures still reach the caller as their own issue.
        if (error instanceof StagingCopyRefused) { return null; }
        throw error;
    }
}

async function copyForPublication(file, output, expected, checkpoint) {
    await withVerifiedFile(file, privateFacts, "publication", async (input, opened) => {
        if (opened.identity !== expected.identity || Number(opened.size) !== expected.size) {
            throw new OperationError(message("publicationOriginalUnknown"));
        }
        await copyHandle(input, output, expected.size, checkpoint);
        await output.sync();
    });
}

module.exports = { changedSource, fileFacts, copyExclusive, withVerifiedFile, withObservedHandle, privateFacts, copyPrivate, copyForPublication };
