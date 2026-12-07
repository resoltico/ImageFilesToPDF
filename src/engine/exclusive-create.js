"use strict";

const fs = require("node:fs");
const { dirname } = require("../core/paths.js");
const { message, issueMessage } = require("../core/messages.js");
const { ISSUE, issuesOf } = require("../core/outcomes.js");
const { UserCanceled, OperationError, errorMessage, isUserCanceled } = require("../core/errors.js");
const { copyForPublication } = require("./file-access.js");
const { BIGINT, pdfEntryFacts } = require("./filesystem.js");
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

async function verifiedCopy(output, size) {
    const claimed = pdfEntryFacts(await output.stat(BIGINT));
    if (claimed.identity && claimed.size === size) { return claimed; }
    throw new OperationError(message("publishedPdfIdentityUnverified"));
}

async function settleFailedClaim({ output, claim, from, expected, error, actualPath, settleExclusiveClaim, rememberClaim }) {
    const { path, strategy } = claim;
    const outcome = await output.close().then(() => settleExclusiveClaim(from, expected, claim)).then((settled) => {
        if (settled.state === "complete") {
            return { ...settled, state: "created", strategy,
                actual: actualPath(path, settled.claimed, settled.directory) };
        }
        rememberClaim(null);
        return settled;
    }).catch((failure) => ({ state: "unknown", diagnostic: { message: errorMessage(error), verification: errorMessage(failure) } }));
    if (outcome.state === "created" || outcome.state === "unknown") { return outcome; }
    const issue = outcome.state === "unrelated" ? issueMessage(ISSUE.publication, "publication", "publicationEntryLeft", { path }) : null;
    if (isUserCanceled(error) && issue) {
        throw new UserCanceled({ cause: error, issues: [...issuesOf(error, "publication"), issue] });
    }
    return { ...failedClaim(error, true, path), ...(issue ? { issue } : {}) };
}

function exclusiveCreateClaim(directoryIdentity, actualPath, { recordExclusiveClaim, settleExclusiveClaim }) {
    return async (from, to, { expected, checkpoint, expectedParent, rememberClaim = () => undefined }) => {
        const folder = dirname(to);
        const directory = directoryIdentity(folder);
        const unchanged = () => directory === directoryIdentity(folder);
        if (expectedParent && directory !== expectedParent) {
            throw new OperationError(message("destinationChanged", { path: folder }));
        }
        let output = null;
        let claim = null;
        try {
            claim = await recordExclusiveClaim(to);
            checkpoint();
            if (!unchanged()) { throw new OperationError(message("destinationChanged", { path: folder })); }
            rememberClaim(claim);
            output = await fs.promises.open(to, CLAIM_FLAGS, DELIVERABLE_MODE);
            if (!unchanged()) { throw new OperationError(message("publishedPdfIdentityUnverified")); }
            await copyForPublication(from, output, expected, checkpoint);
            const claimed = await verifiedCopy(output, expected.size);
            const actual = actualPath(to, claimed, directory);
            await output.close();
            const volumeUUID = claim.volume?.uuid;
            return { state: "created", strategy: "exclusive-create", claimed, actual, ...(volumeUUID && claimed.entryIdentity ? { volumeUUID } : {}) };
        } catch (error) {
            return output ? settleFailedClaim({ output, claim, from, expected, error, actualPath, settleExclusiveClaim, rememberClaim })
                : failedClaim(error, false, to);
        }
    };
}

module.exports = { exclusiveCreateClaim };
