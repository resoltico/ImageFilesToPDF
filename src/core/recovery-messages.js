"use strict";

const RECOVERY_MESSAGES = Object.freeze({
    workspaceCleanupDiagnostic: "Some workspace files could not be removed.",
    workspaceOwnershipUnknown: "Workspace ownership could not be established.",
    interruptedRecovery: "Recovered from an interrupted earlier run: {path}",
    interruptedStagingRetained: "Staging entries from an interrupted run could not be safely removed.",
    interruptedPossibleCopy: "An earlier publication may also have left a copy at {path}.",
    workspaceJournalUnreadable: "An interrupted workspace has a recovery record that could not be read."
});

module.exports = { RECOVERY_MESSAGES };
