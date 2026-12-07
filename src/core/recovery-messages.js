"use strict";

const RECOVERY_MESSAGES = Object.freeze({
    workspaceCleanupDiagnostic: "Some workspace files could not be removed.",
    workspaceOwnershipUnknown: "Workspace ownership could not be established.",
    interruptedRecovery: "Recovered from an interrupted earlier run: {path}",
    interruptedSave: "An earlier run saved a PDF at {path}.",
    publicationEntryLeft: "A file already at {path} was left unchanged.",
    pdfStructureInvalid: "The private PDF has invalid structure.",
    interruptedValidationDeferred: "An interrupted PDF could not be verified and remains in private storage.",
    stagingCleanupFailed: "A staging entry could not be safely removed.",
    interruptedPrivateCopyRetained: "A private PDF copy from an interrupted run could not be safely removed.",
    interruptedStagingRetained: "Staging entries from an interrupted run could not be safely removed.",
    interruptedPossibleCopy: "An earlier publication may also have left a copy at {path}.",
    workspaceJournalUnreadable: "An interrupted workspace has a recovery record that could not be read."
});

module.exports = { RECOVERY_MESSAGES };
