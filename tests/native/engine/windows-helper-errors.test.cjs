"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const { UserCanceled } = require("../../../src/core/errors.js");
const transport = require("../../../src/engine/line-helper.js");
const { fixture } = require("../../integration/lib/workspace-fixture.cjs");

const WINDOWS = process.platform === "win32";
const source = require.resolve("../../../src/engine/platform/win32.js");

function helper(context, respond, stopped = () => false) {
    context.mock.method(transport, "helperSession", (_executable, _args, { validate }) => ({
        async request(request) { return validate(await respond(request), request); },
        close: () => Promise.resolve()
    }));
    delete require.cache[source];
    const instance = require("../../../src/engine/platform/win32.js").windowsNative({ stopped });
    context.after(async () => {
        await instance.close();
        delete require.cache[source];
    });
    return instance;
}

test("Windows decoding distinguishes raw errors, HRESULTs and unknown scratch failures", { skip: !WINDOWS }, async (context) => {
    const { root } = fixture(context);
    const absent = path.join(root, "missing");
    const file = path.join(root, "file");
    fs.writeFileSync(file, "");
    let reply = null;
    const native = helper(context, () => reply);
    for (const code of [5, -2147024891]) {
        reply = { ok: false, code, diagnostic: "Access denied." };
        assert.deepEqual(await native.entries(root), { kind: "unreadable" });
    }
    for (const [scratchParent, code, expected, filesystem] of [
        [file, -2147024713, "setup-directory", "not-a-folder"],
        [root, -2147024893, "windows-platform", undefined],
        [absent, -2146959355, "windows-platform", undefined]
    ]) {
        reply = { ok: false, code, diagnostic: "Scratch creation failed.", scratchParent };
        await assert.rejects(native.entries(root), (error) => {
            const [issue] = error.issues;
            assert.equal(issue.code, expected);
            assert.equal(issue.params.filesystem, filesystem);
            assert.deepEqual(issue.diagnostic, { code, message: "Scratch creation failed." });
            return true;
        });
    }
});

test("Windows listings reject malformed successes and keep a bounded-list refusal typed", { skip: !WINDOWS }, async (context) => {
    const { root } = fixture(context);
    let reply = null;
    const native = helper(context, () => reply);
    for (const value of [{}, [null], [{ name: 7, hidden: false }], [{ name: "page.png", hidden: "false" }]]) {
        const malformed = { ok: true, value };
        reply = malformed;
        await assert.rejects(native.entries(root), (error) =>
            error.issues[0].code === "windows-platform" && error.issues[0].diagnostic === malformed);
    }
    reply = { ok: false, refusal: "directory-too-large" };
    assert.deepEqual(await native.entries(root), { kind: "too-large" });
    reply = { ok: true, value: [{ name: "page.png", hidden: false }] };
    assert.deepEqual(await native.entries(root), reply.value);
});

test("Windows listings distinguish cancellation from unclassified transport failures", { skip: !WINDOWS }, async (context) => {
    const { root } = fixture(context);
    let failure = new Error("Helper pipe closed.");
    const native = helper(context, () => { throw failure; });
    await assert.rejects(native.entries(root), (error) =>
        error.issues[0].code === "windows-platform" && error.issues[0].diagnostic.message === failure.message);
    failure = Object.assign(new Error("No classified issue."), { issues: [] });
    await assert.rejects(native.entries(root), (error) =>
        error.issues[0].code === "windows-platform" && error.issues[0].diagnostic.message === failure.message);
    failure = new UserCanceled();
    await assert.rejects(native.entries(root), (error) => error === failure);
});

test("Windows facts and add-file checks retain unexpected native refusals", { skip: !WINDOWS }, async (context) => {
    const { root } = fixture(context);
    const fault = { ok: false, code: 123, diagnostic: "Unrecognized native failure." };
    let reply = fault;
    const native = helper(context, () => reply);
    await assert.rejects(native.local(root), (error) => error.diagnostic === fault);
    await assert.rejects(native.addFileProblem(root), (error) => error.diagnostic === fault);
    reply = { ok: false, code: 19, diagnostic: "Write-protected volume." };
    assert.equal(await native.addFileProblem(root), "read-only");
    reply = { ok: true, value: true };
    assert.equal(await native.addFileProblem(root), null);
});

test("Windows Downloads preserves absent values and unrecognized registry references", { skip: !WINDOWS }, async (context) => {
    const { root } = fixture(context);
    const unknown = "%IFTP_TEST_UNDEFINED_DOWNLOADS%";
    assert.equal(process.env.IFTP_TEST_UNDEFINED_DOWNLOADS, undefined);
    let value = null;
    const native = helper(context, ({ type }) => {
        assert.equal(type, "downloads");
        return { ok: true, value };
    });
    assert.equal(await native.downloads(), null);
    value = path.join(root, unknown, "Downloads");
    assert.equal(await native.downloads(), value);
});
