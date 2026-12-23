"use strict";

const RECOVERY_MESSAGES = Object.freeze({
    workspaceCleanupDiagnostic: "Some workspace files could not be removed.",
    workspaceOwnershipUnknown: "Workspace ownership could not be established.",
    interruptedRecovery: "Recovered from an interrupted earlier run: {path}",
    interruptedSave: "An earlier run saved a PDF at {path}.",
    publicationEntryLeft: "A file already at {path} was left unchanged. Check it before opening or removing it.",
    pdfStructureInvalid: "The private PDF has invalid structure.",
    interruptedValidationDeferred: "An interrupted PDF at {path} could not be checked. Run a conversion after the file is accessible to retry recovery.",
    interruptedValidationPending: "An earlier run did not finish checking the PDF at {path}. Inspect it before opening or copying it. It will not be recovered automatically.",
    interruptedDownloadsUnavailable: "An interrupted PDF is waiting at {path}. Restore Downloads, then run a conversion to recover it.",
    stagingCleanupFailed: "A staging entry could not be safely removed.",
    interruptedPrivateCopyRetained: "An interrupted PDF remains at {path}. Run a conversion after the destination is accessible to retry cleanup.",
    interruptedStagingRetained: "Files from an interrupted run remain at {path}. Reconnect the destination, then run a conversion to retry cleanup.",
    interruptedPossibleCopy: "A file may remain at {path}. Check it before opening or removing it.",
    workspaceJournalUnreadable: "Files from an earlier run at {path} could not be checked. Preserve any PDFs you need, then contact support.",
    unreadableJournalRecovered: "An unreadable earlier recovery record was cleared. Its PDF is at {path}.",
    unreadableJournalCleared: "An unreadable earlier recovery record for {path} was cleared. No valid PDF remained there.",
    unreadableJournalDeferred: "An unreadable earlier recovery record for {path} was replaced. Restore Downloads or access to the file, then run a conversion to retry."
});

module.exports = { RECOVERY_MESSAGES };
