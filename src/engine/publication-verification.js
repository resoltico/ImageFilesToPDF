"use strict";

const fs = require("node:fs");
const { matchesArtifact } = require("../core/artifacts.js");
const { OperationError, isUserCanceled } = require("../core/errors.js");
const { message } = require("../core/messages.js");
const { dirname } = require("../core/paths.js");
const { privateFacts, withVerifiedFile, withObservedHandle } = require("./file-access.js");
const { readFileBlock } = require("./file-copy.js");
const { isFileIOError } = require("./file-handles.js");
const { BIGINT, pdfEntryFacts } = require("./filesystem.js");
const { entryIdentity, entryVersion, sameFile, identity, identityOnDevice } = require("./path-observation.js");
const { claimVolume, readVolumeIdentity } = require("./publication-volume.js");
const { stagingParent, matchesParent } = require("./publication-staging.js");

const COMPARE_BLOCK_SIZE = 1048576;

function matchesHandle(stats, expected) {
    const held = pdfEntryFacts(stats);
    return matchesArtifact(held, expected) && held.entryIdentity === expected.entryIdentity;
}

async function equalBytes(input, output, size, checkpoint) {
    for (let position = 0; position < size; position += COMPARE_BLOCK_SIZE) {
        const length = Math.min(COMPARE_BLOCK_SIZE, size - position);
        const left = await readFileBlock(input, { position, length }, checkpoint);
        const right = await readFileBlock(output, { position, length }, checkpoint);
        if (left.length !== length || !left.equals(right)) { return false; }
    }
    return true;
}

async function comparePublishedCopies({ staged, final }, { original, publicCopy }, checkpoint) {
    if (original.size !== publicCopy.size) { return false; }
    try {
        return await withVerifiedFile(staged, privateFacts, "cleanup", (input, unusedOriginal, stagedStats) =>
            matchesHandle(stagedStats, original) && withVerifiedFile(final, privateFacts, "cleanup", (output, unusedPublished, publicStats) =>
                matchesHandle(publicStats, publicCopy) && equalBytes(input, output, original.size, checkpoint)));
    } catch (error) {
        if (isUserCanceled(error) || (!(error instanceof OperationError) && !isFileIOError(error))) { throw error; }
        throw new OperationError(message("publicationOriginalRetained"), {
            cause: error, diagnostic: { path: final, message: error.message }
        });
    }
}

const idle = () => undefined;
const leafStats = (path) => fs.lstatSync(path, { ...BIGINT, throwIfNoEntry: false });

function claimFacts(stats) {
    // FSKit uses signed, temporary inode numbers for unallocated FAT32 files.
    // These are only a consistency check during inspection, never evidence of ownership.
    if (!stats?.isFile()) { throw new OperationError(message("publishedPdfIdentityUnverified")); }
    return { identity: `${stats.dev}:${stats.ino}`, size: String(stats.size), version: entryVersion(stats) };
}

function inspectPrefix(staged, original, path, leaf) {
    return withVerifiedFile(staged, privateFacts, "cleanup", (input, unused, stats) => {
        if (!matchesHandle(stats, original)) { throw new OperationError(message("publicationOriginalUnknown")); }
        const observed = { file: path, facts: () => claimFacts(leafStats(path)), describe: claimFacts, stage: "cleanup" };
        return withObservedHandle(observed, (output, seen) => sameFile(leaf, seen) && equalBytes(input, output, Number(leaf.size), idle));
    });
}

function finishPrefix({ path, leaf, matched, original, parent, volume }) {
    const current = leafStats(path);
    if (!current) { return { state: "absent" }; }
    if (!current.isFile() || !sameFile(leaf, claimFacts(current)) || !matched) { return { state: "unrelated" }; }
    if (current.size < BigInt(original.size)) {
        fs.unlinkSync(path);
        return { state: "removed" };
    }
    const claimed = pdfEntryFacts(current);
    if (!claimed.identity) { throw new OperationError(message("publishedPdfIdentityUnverified")); }
    return { state: "complete", claimed, directory: identity(parent), volumeUUID: claimed.entryIdentity ? volume?.uuid ?? null : null };
}

function claimVerification(files, mac) {
    const parentAt = (path) => stagingParent(files, dirname(path));

    async function recordExclusiveClaim(path) {
        const parentIdentity = entryIdentity(parentAt(path));
        const volume = await claimVolume(mac, dirname(path));
        if (!matchesParent(parentAt(path), parentIdentity, volume)) {
            throw new OperationError(message("destinationChanged", { path: dirname(path) }));
        }
        return { path, strategy: "exclusive-create", parentIdentity, volume };
    }

    async function settleExclusiveClaim(staged, original, { path, parentIdentity, volume }) {
        const parent = parentAt(path);
        const observedVolume = volume ? await readVolumeIdentity(mac, dirname(path)) : null;
        const sameVolume = !volume || volume.uuid === observedVolume?.uuid && volume.root === observedVolume.root;
        const bound = volume && sameVolume ? identityOnDevice(parentIdentity, parent.dev, volume.root) : parentIdentity;
        const parentMatches = () => Boolean(bound) && sameVolume && matchesParent(parentAt(path), bound, volume);
        if (!parentMatches()) { return { state: "unrelated" }; }

        const stats = leafStats(path);
        if (!stats) { return { state: "absent" }; }
        if (!stats.isFile() || stats.size > BigInt(original.size)) { return { state: "unrelated" }; }
        const leaf = claimFacts(stats);
        const matches = await inspectPrefix(staged, original, path, leaf);
        if (!parentMatches()) { return { state: "unrelated" }; }
        return finishPrefix({ path, leaf, matched: matches, original, parent, volume });
    }

    return { recordExclusiveClaim, settleExclusiveClaim };
}

module.exports = { comparePublishedCopies, claimVerification };
