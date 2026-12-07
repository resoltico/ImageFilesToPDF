"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const { copyPrivate } = require("../../../src/engine/file-access.js");

test("a private source failure stays distinct from a staging output refusal", async (context) => {
    using scratch = fs.mkdtempDisposableSync(path.join(os.tmpdir(), "iftp-file-access-"));
    const source = path.join(scratch.path, "original.pdf");
    const output = path.join(scratch.path, "ready.pdf");
    fs.writeFileSync(source, "source");
    const { open } = fs.promises;
    const failure = Object.assign(new Error("Cannot read the private original."), { code: "EIO" });
    context.mock.method(fs.promises, "open", (file, ...options) => {
        if (file === source) { throw failure; }
        return open(file, ...options);
    });
    await assert.rejects(() => copyPrivate(source, output, () => undefined), (error) => error === failure);
    assert.equal(fs.existsSync(output), false);
});

test("a staging close failure still reports its mandatory cleanup issue after a failed write", async (context) => {
    using scratch = fs.mkdtempDisposableSync(path.join(os.tmpdir(), "iftp-file-access-"));
    const source = path.join(scratch.path, "original.pdf");
    const output = path.join(scratch.path, "ready.pdf");
    fs.writeFileSync(source, "source");
    const { open } = fs.promises;
    context.mock.method(fs.promises, "open", async (file, ...options) => {
        const handle = await open(file, ...options);
        if (file === output) {
            handle.write = () => { throw Object.assign(new Error("Cannot write the stage."), { code: "EACCES" }); };
            const { close } = handle;
            handle.close = async () => { await close.call(handle); throw new Error("Cannot confirm staging close."); };
        }
        return handle;
    });
    await assert.rejects(() => copyPrivate(source, output, () => undefined), (error) =>
        error.issues?.some(({ code, diagnostic }) => code === "cleanup" && diagnostic.path === output));
});

test("an existing staging occupant and an unexpected rejection never authorize a fallback", async (context) => {
    using scratch = fs.mkdtempDisposableSync(path.join(os.tmpdir(), "iftp-file-access-"));
    const from = path.join(scratch.path, "original.pdf");
    const to = path.join(scratch.path, "ready.pdf");
    fs.writeFileSync(from, "source");
    fs.writeFileSync(to, "unrelated");
    const { open } = fs.promises;
    let rejection = Object.assign(new Error("Already occupied."), { code: "EEXIST" });
    context.mock.method(fs.promises, "open", (file, ...args) =>
        file === to ? Promise.reject(rejection) : open(file, ...args));
    await assert.rejects(() => copyPrivate(from, to, () => undefined), (error) => error === rejection);
    rejection = null;
    await assert.rejects(() => copyPrivate(from, to, () => undefined), (error) => error === null);
    assert.equal(fs.readFileSync(to, "utf8"), "unrelated");
});
