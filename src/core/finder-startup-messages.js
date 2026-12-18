"use strict";

const FINDER_STARTUP_MESSAGES = Object.freeze({
    finderScriptDirectoryUnavailable: "The private Finder script directory could not be established.",
    finderScriptWriteFailed: "The private Finder script file could not be written.",
    finderScriptUnverified: "The private Finder script file could not be verified against the embedded script.",
    finderScriptCleanupFailed: "The private Finder script file or its invocation directory could not be removed.",
    finderScriptLaunchFailed: "The system could not launch the Finder interface.",
    finderScriptNotReady: "The Finder interface did not acknowledge startup.",
    finderStartupCleanupFailed: "{problem}\nThe Finder launcher could not finish startup cleanup.",
    finderStartedCleanupFailed: "The Finder interface started, but the launcher could not finish startup cleanup.",
    finderScriptInvalidInput: "The Finder interface received an invalid selection.",
    finderSelectionTooLarge: "The Finder selection exceeds the transport limit.",
    finderWindowsUnavailable: "The system would not let the Finder interface open windows.",
    finderInterfaceFailed: "The Finder interface could not complete its work."
});

module.exports = { FINDER_STARTUP_MESSAGES };
