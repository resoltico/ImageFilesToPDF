"use strict";

const DIAGNOSTIC_MESSAGES = Object.freeze({
    destinationModeInferred: "Choose a PDF mode only when saving beside sources. An explicit destination determines the mode.",
    destinationTimestampMismatch: "A timestamp is only available for combined PDFs saved beside the sources.",
    jsonTooLarge: "JSON input exceeds {maximum} MiB.",
    toolNotExecutable: "{name} cannot be run as an executable.",
    toolCheckTimedOut: "{name} did not finish its capability check before the deadline.",
    toolCheckUnrecognized: "{name} returned unrecognized results in its capability check.",
    toolVersionTooOld: "{name} {found} is too old. Version {minimum} or later is required.",
    toolCheckFailed: "{name} could not complete its capability check.",
    toolMissingIcc: "ICC color management is unavailable. Install or select an ICC-capable libvips build. If building on Debian, install liblcms2-dev and configure Meson with -Dlcms=enabled.",
    selectedExecutableProblem: "The executable at {path} failed the {name} setup check. {detail}",
    toolOverrideProblem: "{variable}={value} did not select a usable executable for {name}. {detail}",
    chosenExecutableProblem: "The chosen location {path} failed the {name} setup check. {detail}",
    setupDirectoryMissing: "The directory for {variable} does not exist: {path}.",
    setupDirectoryEmptyPath: "{variable} is empty. Set it to a writable local folder or unset it.",
    setupDirectoryMalformedPath: "Set {variable} to a writable local folder. Use a path with more than whitespace and without forbidden Windows characters such as double quotes or wildcards.",
    setupDirectoryNotFolder: "The path for {variable} is blocked by an entry that is not a directory: {path}. Set {variable} to a writable local folder.",
    setupDirectoryDenied: "Permission to use the directory for {variable} was denied: {path}.",
    setupDirectoryReadOnly: "The directory for {variable} is on a read-only volume: {path}.",
    setupDirectoryNoSpace: "The directory for {variable} has insufficient free space: {path}.",
    setupDirectoryUnsupported: "The directory for {variable} is on an unsupported filesystem: {path}.",
    setupDirectoryUnusable: "The directory for {variable} could not be used: {path}.",
    setupDirectoryPathTooLong: "The path {path} is too long for {variable}. Use a shorter, writable local folder.",
    destinationModeChoice: "Choose combined or separate for the PDF mode.",
    destinationPathRequired: "Provide a local destination path.",
    clientProtocolRefused: "The Finder session ended because it received an invalid message.",
    fileUrlQualifier: "A file URL cannot include a query or a fragment.",
    cliStandaloneOption: "The option {option} does not take arguments."
});

module.exports = { DIAGNOSTIC_MESSAGES };
