"use strict";

const { matchesArtifact } = require("../core/artifacts.js");
const { OperationError, isUserCanceled } = require("../core/errors.js");
const { message } = require("../core/messages.js");
const { privateFacts, withVerifiedFile } = require("./file-access.js");
const { readFileBlock } = require("./file-copy.js");
const { isFileIOError } = require("./file-handles.js");
const { pdfEntryFacts } = require("./filesystem.js");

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

module.exports = { comparePublishedCopies };
