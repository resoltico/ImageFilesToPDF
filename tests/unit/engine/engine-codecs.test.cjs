"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { Buffer } = require("node:buffer");
const { gunzipSync } = require("node:zlib");
const { encodeHelperRequest, readHelperReply, windowsReply } = require("../../../src/engine/platform/helper-codec.js");
const { windowsHelperArgs } = require("../../../src/engine/platform/windows-helper.js");
const { MAC_PS, MAC_OSASCRIPT } = require("../../../src/core/system-executables.js");
const { absoluteOr, linuxDownload } = require("../../../src/engine/platform/linux-paths.js");

test("XDG directories use only absolute values and the documented home expansion", () => {
    assert.equal(absoluteOr("/state", "/default"), "/state");
    assert.equal(absoluteOr("relative/state", "/default"), "/default");
    assert.equal(absoluteOr(undefined, "/default"), "/default");
    assert.equal(linuxDownload('XDG_DESKTOP_DIR="$HOME/Desktop"', "/home/test"), null);
    assert.equal(linuxDownload('XDG_DOWNLOAD_DIR="$HOME"', "/home/test"), null);
    assert.equal(linuxDownload('XDG_DOWNLOAD_DIR="$HOME/a/.."', "/home/test"), null);
    assert.equal(linuxDownload('XDG_DOWNLOAD_DIR="relative"', "/home/test"), null);
    assert.equal(linuxDownload('XDG_DOWNLOAD_DIR="$HOME/Fichiers ä" # quoted directory', "/home/test"), "/home/test/Fichiers ä");
    assert.equal(linuxDownload('XDG_DOWNLOAD_DIR="/other/downloads"', "/home/test"), "/other/downloads");
    assert.equal(linuxDownload('XDG_DOWNLOAD_DIR="/literal/\\$name"', "/home/test"), "/literal/$name");
});

test("a Downloads assignment must occupy its own line", () => {
    for (const invalid of [
        'unrelatedXDG_DOWNLOAD_DIR="/wrong"',
        '# XDG_DOWNLOAD_DIR="/wrong"',
        'XDG_DOWNLOAD_DIR_SUFFIX="/wrong"',
        'XDG_DOWNLOAD_DIR=prefix"/wrong"',
        'XDG_DOWNLOAD_DIR="/wrong" trailing-text'
    ]) {
        assert.equal(linuxDownload(invalid, "/home/test"), null, invalid);
    }
    assert.equal(linuxDownload('  XDG_DOWNLOAD_DIR = "/files"  # note', "/home/test"), "/files");
});

test("native helper codecs preserve Unicode and enforce Windows reply fields", () => {
    const request = { type: "packages", paths: ["/Café/🧪"] };
    const plain = encodeHelperRequest(request);
    const ascii = encodeHelperRequest(request, true);
    assert.match(plain, /Café\/🧪/u);
    assert.match(ascii, /^[\p{ASCII}]+$/u);
    assert.deepEqual(readHelperReply(ascii), request);
    assert.deepEqual(readHelperReply(plain), request);
    const none = { ok: true, value: null };
    const failure = { ok: false, code: -2147024891, diagnostic: "Access denied." };
    assert.equal(windowsReply(none), none);
    assert.equal(windowsReply(failure), failure);
    for (const bad of [null, "failed", [], Object.assign([], { ok: true, value: null }), {}, { ok: "yes" },
        { ok: "yes", value: null }, { ok: true },
        { ok: false, code: "1", diagnostic: "failed" }, { ok: false, code: 1 }]) {
        assert.throws(() => windowsReply(bad), /invalid response/u);
    }
    assert.throws(() => readHelperReply("{"), /^Error: The platform helper returned a response that is not valid JSON\.$/u);
});

test("native helper launch declarations use pinned absolute macOS executables and UTF-8 Windows pipes", () => {
    assert.equal(MAC_PS, "/bin/ps");
    assert.equal(MAC_OSASCRIPT, "/usr/bin/osascript");
    const args = windowsHelperArgs();
    assert.deepEqual(args.slice(0,-1), ["-NoLogo","-NoProfile","-NonInteractive","-OutputFormat","Text","-EncodedCommand"]);
    assert.ok(args.join(" ").length < 32000, "The helper must leave room for the executable path within Windows' command line.");
    const script = (encoded) => {
        const launch = Buffer.from(encoded, "base64").toString("utf16le");
        const { groups: { data } } = /FromBase64String\('(?<data>[^']+)'\)/u.exec(launch);
        return gunzipSync(Buffer.from(data, "base64")).toString("utf8");
    };
    const payload = script(args.at(-1));
    for (const token of ["UTF8Encoding", "OpenStandardInput", "OpenStandardOutput", "SetConsoleCtrlHandler",
        "'volume'", "'entries'", "'hidden'", "'downloads'", "'privateDirectory'", "'startTime'", "'move'",
        "'protectCommand'", "'releaseCommand'"]) { assert.ok(payload.includes(token), token); }
    assert.match(payload, /\.WaitForExit\(\)[\s\S]+\.ExitCode[\s\S]+\[Reflection\.Assembly\]::Load/u);
    assert.doesNotMatch(payload, /\$LASTEXITCODE/u);
    assert.equal(script(windowsHelperArgs("Write-Output 'fixture'").at(-1)), "Write-Output 'fixture'");
});

test("a helper reply that is not JSON is refused in the catalog's words", () => {
    // Found by the fuzz gate: JSON.parse's own SyntaxError used to escape.
    const { message } = require("../../../src/core/messages.js");
    assert.throws(() => readHelperReply("not json"), (error) => error.message === message("platformHelperReplyNotJson"));
});

test("a null helper reply is refused in the catalog's words", () => {
    const { message } = require("../../../src/core/messages.js");
    assert.throws(() => windowsReply(null), (error) => error.message === message("windowsHelperInvalidReply"));
});


test("only the Windows entries operation accepts a complete directory-limit refusal", () => {
    const refusal = { ok: false, refusal: "directory-too-large" };
    assert.equal(windowsReply(refusal, { type: "entries" }), refusal);
    for (const [reply, request] of [
        [refusal, { type: "hidden" }],
        [refusal, undefined],
        [{ ...refusal, ok: true }, { type: "entries" }],
        [{ ...refusal, refusal: "unexpected" }, { type: "entries" }],
        [{ ...refusal, value: [] }, { type: "entries" }]
    ]) {
        assert.throws(() => windowsReply(reply, request), /invalid response/u);
    }
});

test("the Windows helper accepts only a complete scratch creation failure", () => {
    const failure = { ok: false, code: -2147024893, diagnostic: "Native directory error.", scratchParent: "C:\\scratch" };
    assert.equal(windowsReply(failure, { type: "protectCommand" }), failure);
    for (const reply of [{ ...failure, scratchParent: "" }, { ...failure, scratchParent: 4 },
        { ...failure, code: "3" }, { ...failure, ok: true, value: true }, { ...failure, extra: true }]) {
        assert.throws(() => windowsReply(reply, { type: "protectCommand" }), /invalid response/u);
    }
});
