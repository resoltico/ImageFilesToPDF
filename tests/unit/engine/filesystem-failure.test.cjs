"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");
const loaded = {};
test.before(() => {
    Object.assign(loaded, require("../../../src/engine/filesystem-failure.js"),
        require("../../../src/engine/directory-components.js"));
});

test("filesystem failures classify by system code with product wording and native diagnostics", () => {
    const cases = [
        ["ENOSPC", "no-space", "The destination volume has insufficient free space."],
        ["EDQUOT", "no-space", "The destination volume has insufficient free space."],
        ["EROFS", "read-only", "The destination is on a read-only volume."],
        ["ENOTSUP", "unsupported", "The destination filesystem does not support a safe save."],
        ["EOPNOTSUPP", "unsupported", "The destination filesystem does not support a safe save."],
        ["ENOSYS", "unsupported", "The destination filesystem does not support a safe save."],
        ["EACCES", "denied", "Permission to save to the destination was denied."],
        ["EPERM", "denied", "Permission to save to the destination was denied."],
        ["EBUSY", "in-use", "The file is in use by another program. Close it there and try again."],
        ["ENOENT", "missing", "The destination folder no longer exists."],
        ["ENOTDIR", "not-a-folder", "The destination folder no longer exists."]
    ];
    for (const [code, filesystem, wording] of cases) {
        const error = Object.assign(new Error("Native text for diagnostics."), { code });
        assert.equal(loaded.filesystemFailure(error), filesystem);
        const adapted = loaded.classifyPublicationError(error);
        assert.equal(adapted.message, wording);
        assert.equal(adapted.cause, error);
        const [{ diagnostic, code: kind, stage, params }] = adapted.issues;
        assert.equal(kind, "publication");
        assert.equal(stage, "publication");
        assert.deepEqual(params, { filesystem });
        assert.deepEqual(diagnostic, { code, message: error.message });
    }
});

test("unknown tool failures keep their original error", () => {
    for (const code of [undefined, "UNEXPECTED", "toString"]) {
        const error = Object.assign(new Error("Unexpected native fault."), { code });
        assert.equal(loaded.filesystemFailure(error), undefined);
        assert.equal(loaded.classifyPublicationError(error), error);
    }
    assert.equal(loaded.filesystemFailure(undefined), undefined);
});

test("path observation derives its kinds from the filesystem failure", () => {
    const cases = { ENOENT: "missing", ENOTDIR: "not-a-folder", ELOOP: "link", EACCES: "unreadable", EPERM: "unreadable",
        ENAMETOOLONG: "unexaminable", EIO: "unexaminable", EBUSY: "in-use" };
    for (const [code, problem] of Object.entries(cases)) { assert.equal(loaded.nativePathProblem({ code }), problem); }
    assert.equal(loaded.nativePathProblem({ code: "EXDEV" }), undefined);
    assert.equal(loaded.nativePathProblem({ code: "UNEXPECTED" }), undefined);
    for (const [code, kind] of [["EEXIST", "exists"], ["EXDEV", "cross-device"], ["EFBIG", "file-too-large"]]) {
        assert.equal(loaded.filesystemFailure({ code }), kind);
    }
});

test("setup directory failures name the selected variable and keep native details separate", () => {
    const path = "/run/private-temp";
    for (const [code, filesystem, wording] of [
        ["ENOENT", "missing", "The directory for TMPDIR does not exist"],
        ["EACCES", "denied", "Permission to use the directory for TMPDIR was denied"],
        ["EROFS", "read-only", "The directory for TMPDIR is on a read-only volume"],
        ["ENOSPC", "no-space", "The directory for TMPDIR has insufficient free space"],
        ["ENOTSUP", "unsupported", "The directory for TMPDIR is on an unsupported filesystem"],
        ["EBUSY", "in-use", "The directory for TMPDIR could not be used"],
        ["EIO", undefined, "The directory for TMPDIR could not be used"]
    ]) {
        const error = Object.assign(new Error("Native setup error."), { code });
        const failure = loaded.setupEnvironmentError(error, "TMPDIR", path);
        const [issue] = failure.issues;
        assert.equal(failure.cause, error);
        assert.equal(failure.message, `${wording}: ${path}.`);
        assert.equal(issue.code, "setup-directory");
        assert.equal(issue.stage, "setup");
        assert.deepEqual(issue.params, { variable: "TMPDIR", path, ...(filesystem ? { filesystem } : {}) });
        assert.deepEqual(issue.diagnostic, { code, message: error.message });
    }
});

test("a native not-a-directory setup failure retains its meaning without component evidence", () => {
    const path = "/run/private-temp";
    const error = Object.assign(new Error("Native setup error."), { code: "ENOTDIR" });
    const [issue] = loaded.setupEnvironmentError(error, "TMPDIR", path).issues;
    assert.deepEqual(issue.params, { variable: "TMPDIR", path, filesystem: "not-a-folder" });
    assert.match(issue.message, /is not a directory/u);
    assert.deepEqual(issue.diagnostic, { code: "ENOTDIR", message: error.message });
});

test("a setup directory path that is too long gives an actionable refusal", () => {
    const path = "/run/private-temp";
    const error = Object.assign(new Error("Native setup error."), { code: "ENAMETOOLONG" });
    const [issue] = loaded.setupEnvironmentError(error, "TEMP", path).issues;
    assert.equal(issue.code, "setup-directory");
    assert.deepEqual(issue.params, { variable: "TEMP", path, filesystem: "name-too-long" });
    assert.match(issue.message, /too long for TEMP\. Use a shorter, writable local folder\./u);
});
