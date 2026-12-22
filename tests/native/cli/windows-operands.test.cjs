"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const { windowsOperands } = require("../../../src/cli/windows-operands.js");
const { OperationError, UserCanceled } = require("../../../src/core/errors.js");
const { fixture } = require("../../integration/lib/workspace-fixture.cjs");

const WINDOWS = process.platform === "win32";

test("Windows wildcard matching handles an exhausted pattern and an unconsumed suffix", { skip: !WINDOWS }, async (context) => {
    const { root } = fixture(context);
    const names = ["a.png", "a.pngx", "a"];
    for (const name of names) { fs.writeFileSync(path.join(root, name), "fixture"); }
    const native = {
        local: context.mock.fn(() => Promise.resolve(true)),
        entries: context.mock.fn(() => Promise.resolve(names.map((name) => ({ name, hidden: false }))))
    };
    const operands = [path.join(root, "?.png"), path.join(root, "a.png*"), path.join(root, "a.png?"), path.join(root, "a?*.png")];
    const matched = await windowsOperands(operands, native);
    assert.deepEqual(matched.map((item) => item.refusal?.code ?? path.win32.basename(item.path)),
        ["a.png", "a.png", "a.pngx", "a.pngx", "wildcard-no-match"]);
    assert.equal(native.local.mock.callCount(), 1);
    assert.equal(native.entries.mock.callCount(), 1);
});

test("Windows wildcard operands preserve path syntax refusals and distinguish missing and blocked parents", { skip: !WINDOWS }, async (context) => {
    const { root } = fixture(context);
    const blocker = path.join(root, "file");
    fs.writeFileSync(blocker, "");
    const literal = ["C:*.png", "\\*.png", "\\\\server\\share\\*.png", "\\\\?\\C:\\*.png"];
    const refused = [path.join(root, "missing", "*.png"), path.join(blocker, "*.png"), path.join(root, "*", "x.png")];
    const native = { local: () => assert.fail("A bad parent must not reach the Windows helper.") };
    const results = await windowsOperands([...literal, ...refused], native);
    assert.deepEqual(results.slice(0, literal.length), literal);
    assert.deepEqual(results.slice(literal.length).map((item) => item.refusal.code), ["not-a-path", "not-a-folder", "wildcard-folder"]);
});

test("Windows wildcard listings preserve the helper's typed directory refusal", { skip: !WINDOWS }, async () => {
    const [unavailable] = await windowsOperands(["*.png"], {
        local: () => Promise.resolve(false),
        entries: () => assert.fail("A nonlocal folder must not be listed.")
    });
    assert.equal(unavailable.refusal.code, "network-path");
    for (const [kind, code] of [["missing", "not-a-path"], ["too-large", "folder-too-large"], ["unreadable", "unreadable"]]) {
        const [item] = await windowsOperands(["*.png"], { local: () => Promise.resolve(true), entries: () => Promise.resolve({ kind }) });
        assert.equal(item.refusal.code, code);
    }
});

test("Windows wildcard listing failures preserve issued faults, Stop, and native detail", { skip: !WINDOWS }, async () => {
    const issued = new OperationError("Previously reported.", { issues: [{ code: "windows-platform" }] });
    for (const error of [issued, new OperationError("No classified issue.", { issues: [] }), new UserCanceled()]) {
        const native = { local: () => Promise.resolve(true), entries: () => Promise.reject(error) };
        if (error === issued || error instanceof UserCanceled) {
            await assert.rejects(windowsOperands(["*.png"], native), (failure) => failure === error);
        } else {
            await assert.rejects(windowsOperands(["*.png"], native), (failure) =>
                failure.issues[0].diagnostic.message === error.message);
        }
    }
    const diagnostic = { code: 123, message: "Native directory detail." };
    const fault = new OperationError("Lookup failed.", { diagnostic });
    await assert.rejects(windowsOperands(["*.png"], { local: () => Promise.reject(fault) }), (error) =>
        error.issues[0].code === "windows-platform" && error.issues[0].diagnostic === diagnostic);
});
