"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
test("Windows path grammar distinguishes ordinary names from ambiguous namespaces", () => {
    const { ordinaryWindowsPath } = require("../../../src/engine/path-syntax.js");
    for (const name of ["C:\\Photos\\été.png", "D:/Folder/photo.jpg", "photos\\café.png", "..\\photo.png",
        "C:/./sub/photo.png", "C:/folder//photo.png", "name with spaces.jpg", "myCON.jpg"]) {
        assert.equal(ordinaryWindowsPath(name), null, name);
    }
    for (const [name, problem, component] of [
        ["C:photo.jpg", "drive-relative", "C:"], ["\\rooted\\photo.jpg", "root-relative", "\\"],
        ["\\\\server\\folder\\photo.jpg", "network-path", "\\\\server\\folder\\photo.jpg"],
        ["\\\\?\\C:\\photo.png", "device-namespace", "\\\\?\\"],
        ["C:\\folder\\\\?\\photo.png", "forbidden-character", "?"],
        ["C:\\folder\\??\\photo.png", "forbidden-character", "??"],
        ["C:/folder/photo.png:stream", "alternate-stream", "photo.png:stream"],
        ["C:/NUL.png", "reserved-device-name", "NUL.png"], ["C:/COM¹.jpg", "reserved-device-name", "COM¹.jpg"],
        ["trailing space .png ", "trailing-dot-or-space", "trailing space .png "],
        ["trailing-dot.", "trailing-dot-or-space", "trailing-dot."], ["C:/bad*.png", "forbidden-character", "bad*.png"],
        ["資".repeat(256), "name-too-long", "資".repeat(256)]
    ]) {
        assert.deepEqual(ordinaryWindowsPath(name), { problem, component }, name);
    }
});

test("Windows patterns validate their literal parts and count the shortest possible filename", () => {
    const { ordinaryWindowsPath } = require("../../../src/engine/path-syntax.js");
    const atLimit = `${"x".repeat(250)}?*.png`;
    const overLimit = `${"x".repeat(251)}?*.png`;
    assert.equal(ordinaryWindowsPath(`C:/Photos/${atLimit}`, true), null);
    for (const [file, problem, component] of [
        ["C:/Photos/bad:*", "alternate-stream", "bad:*"],
        ["C:/bad*/photo?.png", "forbidden-character", "bad*"],
        ["C:/Photos/CON .png", "reserved-device-name", "CON .png"],
        [`C:/Photos/${overLimit}`, "name-too-long", overLimit]
    ]) {
        assert.deepEqual(ordinaryWindowsPath(file, true), { problem, component });
    }
});

test("Windows tool paths keep the normalized path behind the native prefix", () => {
    const { isDriveAbsolute, windowsToolPath, windowsOutputName } = require("../../../src/engine/path-syntax.js");
    assert.equal(isDriveAbsolute("C:/"), true);
    assert.equal(isDriveAbsolute("C:\\photos"), true);
    assert.equal(isDriveAbsolute("C:photos"), false);
    assert.equal(isDriveAbsolute("CC:/photos"), false);
    assert.equal(windowsToolPath("c:/folder/sub/../été.png"), "\\\\?\\c:\\folder\\été.png");
    assert.equal(windowsOutputName("con.jpg"), "_con.jpg");
    assert.equal(windowsOutputName("NUL"), "_NUL");
    assert.equal(windowsOutputName("myCON.jpg"), "myCON.jpg");
    assert.equal(windowsOutputName("photo.jpg"), "photo.jpg");
});

test("Windows scratch paths refuse ambiguous names without adopting source path restrictions", () => {
    const { windowsScratchPathProblem } = require("../../../src/engine/path-syntax.js");
    for (const value of ["C:\\tēmp 資料", "relative path", "C:relative", "\\root",
        "\\\\host\\share", ".\\parent\\..\\child", "C:/temp/."]) {
        assert.equal(windowsScratchPathProblem(value), null, value);
    }
    for (const [value, reason] of [
        ["part|name", "forbidden-character"], ["part<name", "forbidden-character"], ["part\tname", "forbidden-character"],
        ["part?name", "forbidden-character"], ["part*name", "forbidden-character"], ['"C:\\temp"', "forbidden-character"],
        ["C:\\folder:stream\\part*name", "forbidden-character"],
        ["\\\\?\\C:\\temp", "device-namespace"], ["\\??\\C:\\temp", "device-namespace"],
        ["\\\\.\\C:\\temp", "device-namespace"], ["C:\\temp:stream", "alternate-stream"],
        ["C:\\foo.\\temp", "trailing-dot-or-space"], ["relative ", "trailing-dot-or-space"]
    ]) {
        assert.equal(windowsScratchPathProblem(value), reason, value);
    }
});

test("only a drive letter at the very start makes a drive path", () => {
    const { ordinaryWindowsPath } = require("../../../src/engine/path-syntax.js");
    assert.equal(ordinaryWindowsPath("C:photo.png").problem, "drive-relative");
    assert.equal(ordinaryWindowsPath("C:\\photo.png"), null);
    assert.equal(ordinaryWindowsPath("1:photo.png").problem, "alternate-stream");
    assert.equal(ordinaryWindowsPath("photos\\x.png"), null);
});
