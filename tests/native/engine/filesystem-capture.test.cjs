"use strict";
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const { localFilesystem } = require("../../../src/engine/filesystem.js");
const { useFileHandle } = require("../../../src/engine/file-handles.js");
const { message } = require("../../../src/core/messages.js");

function fixture(context) {
    const folder = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "iftp-capture-"))).replaceAll("\\", "/");
    context.after(() => fs.rmSync(folder, { recursive: true, force: true }));
    const input = `${folder}/image.jpg`, output = `${folder}/capture.jpg`;
    fs.writeFileSync(input, "original");
    return { input, output, sources: localFilesystem(null, null).sources };
}

test("nested capture handles each close once and preserve all three failures in order", async (context) => {
    const { input, output } = fixture(context);
    const order = [];
    async function opening(file, flags, name) {
        const handle = await fs.promises.open(file, flags);
        const { close } = handle;
        context.mock.method(handle, "close", async () => {
            await close.call(handle);
            order.push(name);
            throw Object.assign(new Error(`${name} close failed`), { code: "EIO" });
        });
        return handle;
    }
    const primary = new TypeError("Copy work fault.");
    const reader = await opening(input, "r", "input");
    const copying = useFileHandle(reader, input, "preparation", async () => {
        const writer = await opening(output, "wx", "output");
        return useFileHandle(writer, output, "preparation", () => { throw primary; });
    });
    await assert.rejects(copying, (error) => {
        assert.equal(error.cause.cause, primary);
        assert.deepEqual(error.issues.map(({ code, message: text }) => [code, text]), [
            ["fault", primary.message], ["cleanup", "output close failed"], ["cleanup", "input close failed"]
        ]);
        return true;
    });
    assert.deepEqual(order, ["output", "input"]);
});

test("a rejection without a reason remains fatal when closing the handle also fails", async (context) => {
    const { input } = fixture(context);
    const handle = await fs.promises.open(input, "r");
    const { close } = handle;
    const closing = context.mock.method(handle, "close", async () => {
        await close.call(handle);
        throw Object.assign(new Error("Cannot close the source handle."), { code: "EIO" });
    });
    // eslint-disable-next-line prefer-promise-reject-errors -- Model a rejected operation without a fault value.
    await assert.rejects(useFileHandle(handle, input, "preparation", () => Promise.reject()), (error) => {
        assert.deepEqual(error.issues.map(({ code, message: text }) => [code, text]), [
            ["fault", "Unknown error"], ["cleanup", "Cannot close the source handle."]
        ]);
        return true;
    });
    assert.equal(closing.mock.callCount(), 1);
});

test("a capture without a fault value propagates the original rejection", async (context) => {
    const { input, output, sources } = fixture(context);
    const admitted = await sources.facts(input);
    const { open } = fs.promises;
    // eslint-disable-next-line prefer-promise-reject-errors -- Model a rejected operation without a fault value.
    context.mock.method(fs.promises, "open", (file, ...options) => file === input ? Promise.reject() : open(file, ...options));
    await assert.rejects(sources.capture(input, output, admitted), (error) => error === undefined);
    assert.equal(fs.existsSync(output), false);
});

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
    const failure = Object.assign(new TypeError("Unexpected capture-stat failure."), { code: "ERR_INVALID_ARG_TYPE" });
    const { lstatSync } = fs;
    context.mock.method(fs, "lstatSync", (file, ...rest) => {
        if (file === output) { throw failure; }
        return lstatSync(file, ...rest);
    });
    assert.throws(() => sources.verifyCaptured(captured), (error) => error === failure);
});

test("lookup treats a parent replaced by a file during the path check as missing", {
    skip: process.platform === "win32"
}, async (context) => {
    const { input } = fixture(context);
    const parent = `${path.dirname(input)}/parent`;
    const moved = `${parent}.moved`;
    const file = `${parent}/photo.png`;
    fs.mkdirSync(parent);
    fs.writeFileSync(file, "image bytes");
    const { lstatSync } = fs;
    let replaced = false;
    context.mock.method(fs, "lstatSync", (target, ...args) => {
        const stats = lstatSync(target, ...args);
        if (target === parent && !replaced) {
            replaced = true;
            fs.renameSync(parent, moved);
            fs.writeFileSync(parent, "new owner");
        }
        return stats;
    });
    const { tree } = localFilesystem(null, null);
    assert.equal((await tree.inspect(file)).kind, "missing");
    assert.equal(replaced, true);
    assert.throws(() => lstatSync(file), { code: "ENOTDIR" });
    assert.equal(fs.readFileSync(`${moved}/photo.png`, "utf8"), "image bytes");
    assert.equal(fs.readFileSync(parent, "utf8"), "new owner");
});

test("an invalid enumeration value surfaces the decoder fault", async (context) => {
    const { input } = fixture(context);
    const directory = path.dirname(input);
    const { tree } = localFilesystem(null, null);
    const expected = await tree.inspect(directory);
    const { readdirSync } = fs;
    context.mock.method(fs, "readdirSync", (target, ...args) =>
        target === directory && args[0]?.encoding === "buffer" ? [Symbol("invalid native entry")] : readdirSync(target, ...args));
    await assert.rejects(() => tree.entries(directory, expected, true), { code: "ERR_INVALID_ARG_TYPE" });
});

test("a decoder fault without a reason propagates separately from malformed UTF-8", async (context) => {
    const { input } = fixture(context);
    const directory = path.dirname(input);
    const { tree } = localFilesystem(null, null);
    const expected = await tree.inspect(directory);
    // eslint-disable-next-line no-throw-literal -- Model a native decoder failure without a fault value.
    context.mock.method(TextDecoder.prototype, "decode", () => { throw undefined; });
    await assert.rejects(tree.entries(directory, expected, true), (error) => error === undefined);
});

test("an invalid macOS helper response makes a file unexaminable", async (context) => {
    const { input } = fixture(context);
    const { tree } = localFilesystem(null, { request: () => ({}) });
    assert.equal((await tree.inspect(input)).kind, "unexaminable");
});

test("hydration can update the version while a same-size replacement cannot stand in for the source", async (context) => {
    const { input, sources } = fixture(context);
    const before = await sources.facts(input);
    const observer = (hydrateCloudFile) => localFilesystem({ local: () => Promise.resolve(true), hydrateCloudFile }, null).sources;
    const updated = await observer((file) => {
        fs.utimesSync(file, new Date("2020-01-01T00:00:00Z"), new Date("2020-01-01T00:00:00Z"));
        return Promise.resolve(true);
    }).facts(input);
    assert.equal(updated.identity, before.identity);
    assert.equal(updated.size, before.size);
    assert.notEqual(updated.version, before.version);

    const moved = `${input}.moved`;
    await assert.rejects(() => observer((file) => {
        fs.renameSync(file, moved);
        fs.writeFileSync(file, "replaced");
        return Promise.resolve(true);
    }).facts(input), ({ issues }) => issues[0].message === message("sourceChanged"));
    assert.equal(fs.readFileSync(moved, "utf8"), "original");
    assert.equal(fs.readFileSync(input, "utf8"), "replaced");
});

test("a removed source and a directory replacing it have distinct refusals", async (context) => {
    const { sources, input } = fixture(context);
    const selected = await sources.facts(input);
    fs.unlinkSync(input);
    await assert.rejects(sources.facts(input, selected), (error) => error.issues[0].code === "missing");
    fs.mkdirSync(input);
    await assert.rejects(sources.facts(input, selected), (error) => error.issues[0].code === "changed");
});
