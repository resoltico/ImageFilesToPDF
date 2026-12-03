"use strict";
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const { localFilesystem } = require("../../../src/engine/filesystem.js");
const { message } = require("../../../src/core/messages.js");

function fixture(context) {
    const folder = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "iftp-capture-"))).replaceAll("\\", "/");
    context.after(() => fs.rmSync(folder, { recursive: true, force: true }));
    const input = `${folder}/image.jpg`, output = `${folder}/capture.jpg`;
    fs.writeFileSync(input, "original");
    return { input, output, sources: localFilesystem(null, null).sources };
}

test("capture refuses a different stored file after the exclusive copy handle closes", async (context) => {
    const { input, output, sources } = fixture(context);
    const { open } = fs.promises;
    const displaced = `${output}.owned`;
    context.mock.method(fs.promises, "open", async (file, ...options) => {
        const handle = await open(file, ...options);
        if (file === output) {
            const { close } = handle;
            Object.assign(handle, { async close() {
                await close.call(handle);
                fs.renameSync(output, displaced);
                fs.writeFileSync(output, "replaced");
            } });
        }
        return handle;
    });
    const admitted = await sources.facts(input);
    await assert.rejects(() => sources.capture(input, output, admitted), (error) =>
        error.issues[0].source === input && error.cause.message === message("privateCopyIdentityUnverified"));
    assert.equal(fs.readFileSync(input, "utf8"), "original");
    assert.equal(fs.readFileSync(displaced, "utf8"), "original");
    assert.equal(fs.readFileSync(output, "utf8"), "replaced");
});

test("a real zero-byte prefix read cannot establish an unknown image signature", async (context) => {
    const { input, sources } = fixture(context);
    const admitted = await sources.facts(input);
    assert.equal((await sources.prefix(input, admitted)).toString(), "original");
    const { readSync } = fs;
    context.mock.method(fs, "readSync", (...args) => {
        fs.truncateSync(input, 0);
        const length = readSync(...args);
        assert.equal(length, 0);
        return length;
    });
    await assert.rejects(() => sources.prefix(input, admitted), { message: message("sourceAttributesUnavailable") });
});

test("a missing capture reports the original source while an unexpected stat fault escapes", async (context) => {
    const { input, output, sources } = fixture(context);
    const captured = await sources.capture(input, output, await sources.facts(input));
    fs.unlinkSync(output);
    assert.throws(() => sources.verifyCaptured(captured), ({ issues }) => issues[0].source === input &&
        issues[0].diagnostic.message === message("privateCopyIdentityUnverified"));
    const failure = new TypeError("Unexpected capture-stat failure.");
    const { lstatSync } = fs;
    context.mock.method(fs, "lstatSync", (file, ...rest) => {
        if (file === output) { throw failure; }
        return lstatSync(file, ...rest);
    });
    assert.throws(() => sources.verifyCaptured(captured), (error) => error === failure);
});
