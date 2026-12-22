"use strict";
const { formatList } = require("./formatting.js");
const { OperationError } = require("./errors.js");
const { message, issueMessage, issueMessages } = require("./messages.js");
const { FINDER_EXECUTABLES } = require("./executable-search.js");
const { RUN_OUTCOME } = require("./outcomes.js");
const { installGuide } = require("./installation-guide.js");
const { displayPath } = require("./display-path.js");

const MINIMUM_PDFCPU_VERSION = "0.16.4";
const MINIMUM_VIPS_VERSION = "8.19.0";
const ICC_COLOR_MANAGEMENT = "icc-color-management";

function setupIssue(code, wording, params = {}, rendered = params) {
    return { ...issueMessage(code, "setup", wording, rendered), params, ...(rendered === params ? {} : { messageParams: rendered }) };
}

function chosenExecutableIssue(name, path) {
    return setupIssue("chosen-executable-invalid", "chosenExecutableInvalid", { name, path });
}

const TOOL_CHECK_CAUSES = Object.freeze({
    missing: "toolMissing",
    "not-executable": "toolNotExecutable",
    "not-started": "toolNotStarted",
    "timed-out": "toolCheckTimedOut",
    "unrecognized-output": "toolCheckUnrecognized",
    "too-old": "toolVersionTooOld",
    failed: "toolCheckFailed"
});

const SETUP_DIRECTORY_FAILURES = Object.freeze({
    missing: "setupDirectoryMissing", "not-a-folder": "setupDirectoryNotFolder",
    "empty-path": "setupDirectoryEmptyPath", "malformed-path": "setupDirectoryMalformedPath",
    "device-namespace": "setupDirectoryNamespace", "alternate-stream": "setupDirectoryStream",
    "trailing-dot-or-space": "setupDirectoryTrailingDotSpace",
    denied: "setupDirectoryDenied", "read-only": "setupDirectoryReadOnly",
    "no-space": "setupDirectoryNoSpace", unsupported: "setupDirectoryUnsupported", "name-too-long": "setupDirectoryPathTooLong",
    "in-use": "setupDirectoryUnusable"
});

function setupDirectoryProblem(variable, path, filesystem) {
    const known = Object.hasOwn(SETUP_DIRECTORY_FAILURES, filesystem);
    const params = { variable, path, ...(known ? { filesystem } : {}) };
    return setupIssue("setup-directory", known ? SETUP_DIRECTORY_FAILURES[filesystem] : "setupDirectoryUnusable", params);
}

function setupToolProblem(code, name, override, { selectedPath, ...failure }) {
    const { cause } = failure;
    const params = { name, ...failure };
    const missingIcc = failure.capability === ICC_COLOR_MANAGEMENT;
    const wording = cause === "not-started" && failure.nativeCode ? "toolNativeStartError" : TOOL_CHECK_CAUSES[cause];
    const launchWording = failure.launchProblem === "missing-dll" ? "toolMissingDll" : wording;
    const id = missingIcc ? "toolMissingIcc" : launchWording;
    const detail = message(id, params);
    if (override && Object.hasOwn(override, "path")) {
        const chosen = { ...params, path: override.path };
        return setupIssue("chosen-executable-invalid", "chosenExecutableProblem", chosen, { ...chosen, detail });
    }
    if (override) {
        const located = { ...params, variable: override.variable, value: override.value };
        return setupIssue(code, "toolOverrideProblem", located, { ...located, value: displayPath(JSON.stringify(located.value)), detail });
    }
    if (missingIcc || cause === "not-started") {
        return setupIssue(code, "selectedExecutableProblem", { ...params, path: selectedPath }, { ...params, path: selectedPath, detail });
    }
    return setupIssue(code, id, params);
}

function installHint(automatic, platform) {
    const packages = [...new Set(automatic.map(({ params }) => params.name === "pdfcpu" ? "pdfcpu" : "libvips"))];
    const params = { platform, packages };
    return setupIssue("install-hint", "toolInstall", params, { packages: formatList(packages), guide: installGuide(platform) });
}

function setupFailure(problems, platform) {
    const automatic = problems.filter(({ code, params }) =>
        params.cause === "not-started" ||
        (code !== "chosen-executable-invalid" && !Object.hasOwn(params, "variable") && ["missing", "too-old"].includes(params.cause)));
    const issues = automatic.length > 0 ? [...problems, installHint(automatic, platform)] : problems;
    return new OperationError(issueMessages(issues), { issues });
}

function windowsPlatformProblem(diagnostic) {
    const issue = setupIssue("windows-platform", "windowsPlatformSetupFailed");
    return new OperationError(issue.message, { issues: [{ ...issue, diagnostic }] });
}

const TOOL_CHOICE_CODES = new Set(["chosen-executable-invalid", "tool-missing", "tool-unusable"]);

function offeredExecutable({ code, params }) {
    if (code === "runtime-unavailable") { return "node"; }
    return TOOL_CHOICE_CODES.has(code) ? params.name : null;
}

function executableChoices({ state, issues }) {
    if (state !== RUN_OUTCOME.setupFailed) { return []; }
    const offered = new Set(issues.map(offeredExecutable));
    return FINDER_EXECUTABLES.filter((name) => offered.has(name));
}

module.exports = { MINIMUM_PDFCPU_VERSION, MINIMUM_VIPS_VERSION, ICC_COLOR_MANAGEMENT, TOOL_CHECK_CAUSES,
    SETUP_DIRECTORY_FAILURES, setupToolProblem, setupDirectoryProblem, setupFailure, windowsPlatformProblem,
    chosenExecutableIssue, executableChoices };
