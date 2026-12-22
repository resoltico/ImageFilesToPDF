"use strict";
const path = require("node:path");
const { MAX_FILENAME_UNITS } = require("../core/limits.js");

const DRIVE_PREFIX_LENGTH = 2;
const ABSOLUTE_DRIVE = /^[a-z]:[/\\]/iu;
const NAMESPACE = /^[/\\][/\\][?.][/\\]|^[/\\]\?\?[/\\]/u;
const DEVICE = /^(?:CON|PRN|AUX|NUL|CONIN\$|CONOUT\$|(?:COM|LPT)[1-9¹²³]) *(?:\.|$)/iu;
// eslint-disable-next-line no-control-regex -- Win32 forbids control characters in ordinary path components.
const INVALID = /[<>"|\x00-\x1F]/u;
const WILDCARD = /[*?]/u;

// A drive letter and a colon at the very start, as in C:photo.png.
const DRIVE_LETTERS = "abcdefghijklmnopqrstuvwxyz";

function hasDrive(value) {
    return DRIVE_LETTERS.includes(value.charAt(0).toLowerCase()) && value.charAt(1) === ":";
}

function isDriveAbsolute(value) {
    return ABSOLUTE_DRIVE.test(value);
}

function forbiddenCharacters(value, pattern) {
    return INVALID.test(value) || (!pattern && WILDCARD.test(value));
}

function forbiddenWindowsDirectoryCharacters(value) {
    // Namespace markers are path syntax. The remaining characters are literal.
    return forbiddenCharacters(value.replace(NAMESPACE, ""), false);
}

function ordinaryWindowsPath(value, wildcardLeaf = false) {
    const namespace = NAMESPACE.exec(value);
    if (namespace) { return { problem: "device-namespace", component: namespace[0] }; }
    if (/^[/\\]{2}/u.test(value)) { return { problem: "network-path", component: value }; }
    if (/^[/\\]/u.test(value)) { return { problem: "root-relative", component: value[0] }; }
    const drive = hasDrive(value);
    if (drive && !isDriveAbsolute(value)) { return { problem: "drive-relative", component: value.slice(0, DRIVE_PREFIX_LENGTH) }; }
    const components = value.slice(drive ? DRIVE_PREFIX_LENGTH : 0).split(/[/\\]/u).filter((part) => part !== "." && part !== "..");
    for (const [index, component] of components.entries()) {
        const pattern = wildcardLeaf && index === components.length - 1;
        if (component.includes(":")) { return { problem: "alternate-stream", component }; }
        if (forbiddenCharacters(component, pattern)) { return { problem: "forbidden-character", component }; }
        if (/[ .]$/u.test(component)) { return { problem: "trailing-dot-or-space", component }; }
        if (DEVICE.test(component)) { return { problem: "reserved-device-name", component }; }
        if ((pattern ? component.replaceAll("*", "") : component).length > MAX_FILENAME_UNITS) { return { problem: "name-too-long", component }; }
    }
    return null;
}

function windowsToolPath(file) {
    return `\\\\?\\${path.win32.normalize(file)}`;
}

function windowsOutputName(name) {
    return DEVICE.test(name) ? `_${name}` : name;
}

module.exports = { isDriveAbsolute, forbiddenWindowsDirectoryCharacters, ordinaryWindowsPath, windowsToolPath, windowsOutputName };
