"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { chosenExecutableIssue, executableChoices, setupDirectoryProblem, setupToolProblem, setupFailure } = require("../../../src/core/setup.js");

test("only eligible setup problems offer each known executable once", () => {
    const problems = [
        setupToolProblem("tool-unusable", "vipsheader", { path: "/old tool" }, { cause: "failed" }),
        setupToolProblem("tool-missing", "vips", undefined, { cause: "missing" }),
        { code: "runtime-unavailable", params: {} },
        chosenExecutableIssue("node", "/gone"),
        { code: "fault", params: {} },
        { code: "tool-unusable", params: { name: "unknown" } }
    ];
    assert.deepEqual(executableChoices({ state: "setup-failed", issues: problems }), ["node", "vips", "vipsheader"]);
    assert.deepEqual(executableChoices({ state: "incomplete", issues: problems }), []);
    assert.deepEqual(executableChoices({ state: "setup-failed", issues: [problems[4]] }), []);
});

test("an unusable chosen tool is reported by path and does not get an automatic installation hint", () => {
    for (const code of ["override-invalid", "tool-unusable"]) {
        const result = setupToolProblem(code, "vipsheader", { path: "local tool" }, { cause: "failed" });
        assert.deepEqual(result.params, { name: "vipsheader", cause: "failed", path: "local tool" });
        assert.equal(result.code, "chosen-executable-invalid");
        assert.match(result.message, /chosen location local tool.*vipsheader/u);
        assert.deepEqual(setupFailure([result], "darwin").issues, [result]);
    }
});

test("each eligible problem offers its own executable, and nothing else does", () => {
    const offer = (issue) => executableChoices({ state: "setup-failed", issues: [issue] });
    assert.deepEqual(offer({ code: "runtime-unavailable", params: {} }), ["node"]);
    assert.deepEqual(offer(chosenExecutableIssue("vips", "/gone")), ["vips"]);
    assert.deepEqual(offer(setupToolProblem("tool-missing", "pdfcpu", undefined, { cause: "missing" })), []);
    assert.deepEqual(offer(setupToolProblem("tool-unusable", "vipsheader", undefined, { cause: "failed" })), ["vipsheader"]);
    assert.deepEqual(offer(setupToolProblem("override-invalid", "vips", { variable: "IMAGE_FILES_TO_PDF_VIPS", value: "x" }, { cause: "not-executable" })), []);
    assert.deepEqual(offer({ code: "install-hint", params: { name: "vips" } }), []);
});

test("setup wording distinguishes each cause and names the version only when a release is below the floor", () => {
    const cases = [
        [{ cause: "missing" }, "vips could not be found."],
        [{ cause: "not-executable" }, "vips cannot be run as an executable."],
        [{ cause: "timed-out" }, "vips did not finish its capability check before the deadline."],
        [{ cause: "unrecognized-output" }, "vips returned unrecognized results in its capability check."],
        [{ cause: "too-old", found: "8.18.8", minimum: "8.19.0" }, "vips 8.18.8 is too old. Version 8.19.0 or later is required."],
        [{ cause: "failed" }, "vips could not complete its capability check."]
    ];
    for (const [failure, text] of cases) {
        const { stage, params, message } = setupToolProblem("tool-unusable", "vips", undefined, failure);
        assert.deepEqual([stage, params, message], ["setup", { name: "vips", ...failure }, text]);
    }
    const explicit = setupToolProblem("override-invalid", "vips", { variable: "IMAGE_FILES_TO_PDF_VIPS", value: "rel/vips" }, { cause: "not-executable" });
    assert.equal(explicit.message, 'IMAGE_FILES_TO_PDF_VIPS="rel/vips" did not select a usable executable for vips. vips cannot be run as an executable.');
});

test("native launch codes explain only a failure to start the tool", () => {
    const selectedPath = "C:/Tools/vips.exe";
    for (const [failure, detail] of [
        [{ cause: "not-started" }, "vips could not be started. No specific launch error was reported."],
        [{ cause: "not-started", nativeCode: "ENOENT" }, "vips could not be started. The launch error code was ENOENT."],
        [{ cause: "not-started", nativeCode: 126, launchProblem: "missing-dll" },
            "vips could not be started because a required Windows DLL could not be found."]
    ]) {
        const issue = setupToolProblem("tool-unusable", "vips", undefined, { ...failure, selectedPath });
        assert.equal(issue.messageId, "selectedExecutableProblem");
        assert.deepEqual(issue.params, { name: "vips", ...failure, path: selectedPath });
        assert.equal(issue.messageParams.detail, detail);
    }
    const failed = setupToolProblem("tool-unusable", "vips", undefined, { cause: "failed", nativeCode: "EIO", selectedPath });
    assert.equal(failed.message, "vips could not complete its capability check.");
});

test("installation guidance can follow one eligible problem among several", () => {
    const old = { cause: "too-old", found: "8.18.8", minimum: "8.19.0" };
    const automatic = setupToolProblem("tool-unusable", "vips", undefined, old);
    assert.deepEqual(setupFailure([automatic], "darwin").issues.map(({ code }) => code), ["tool-unusable", "install-hint"]);
    const explicit = setupToolProblem("tool-unusable", "vips", { variable: "IMAGE_FILES_TO_PDF_VIPS", value: "/old/vips" }, old);
    const chosen = setupToolProblem("tool-missing", "vips", { path: "/missing/vips" }, { cause: "missing" });
    assert.deepEqual(setupFailure([explicit, chosen], "darwin").issues, [explicit, chosen]);
    const missing = setupToolProblem("tool-missing", "vips", undefined, { cause: "missing" });
    const notStarted = setupToolProblem("tool-unusable", "vips", { path: "/chosen/vips" }, { cause: "not-started" });
    for (const eligible of [missing, notStarted]) {
        const mixed = setupFailure([explicit, eligible], "win32").issues;
        assert.deepEqual(mixed.slice(0, -1), [explicit, eligible]);
        assert.equal(mixed.at(-1).code, "install-hint");
        assert.deepEqual(mixed.at(-1).params, { platform: "win32", packages: ["libvips"] });
    }
});

test("directory setup distinguishes the Windows path forms it refuses", () => {
    for (const [filesystem, path, messageId, wording] of [
        ["empty-path", "", "setupDirectoryEmptyPath", /TEMP is empty/u],
        ["malformed-path", 'C:/bad"name', "setupDirectoryMalformedPath", /without forbidden Windows characters/u],
        ["device-namespace", "//?/C:/temp", "setupDirectoryNamespace", /uses a Windows namespace prefix/u],
        ["alternate-stream", "C:/temp:stream", "setupDirectoryStream", /names an alternate data stream/u],
        ["trailing-dot-or-space", "C:/temp.", "setupDirectoryTrailingDotSpace", /ending in a dot or space/u]
    ]) {
        const issue = setupDirectoryProblem("TEMP", path, filesystem);
        assert.equal(issue.code, "setup-directory");
        assert.equal(issue.stage, "setup");
        assert.equal(issue.messageId, messageId);
        assert.deepEqual(issue.params, { variable: "TEMP", path, filesystem });
        assert.match(issue.message, wording);
    }
});
