"use strict";
const { env, platform } = require("node:process");

// An explicit undefined prevents Node from copying its coverage directory.
const pinned = { LC_ALL: "C", TZ: "UTC", NODE_V8_COVERAGE: undefined };
const windowsScratch = ["TEMP", "TMP"];
const vipsSettings = ["VIPS_CONCURRENCY", "VIPS_DISC_THRESHOLD", "VIPS_BLOCK_UNTRUSTED"];

function selected(source, names) {
    return Object.fromEntries(names.filter((name) => source[name] !== undefined).map((name) => [name, source[name]]));
}

function systemEnvironment() {
    if (platform !== "win32") { return { ...pinned }; }
    const system = selected(env, ["SystemRoot", ...windowsScratch]);
    // libuv supplies OS-required variables (including PATH) if omitted. Only
    // the native tools need the caller's PATH for Windows DLL resolution.
    return { ...pinned, ...system, PATH: system.SystemRoot ? `${system.SystemRoot}\\System32` : "" };
}

function toolEnvironment(settings = {}) {
    const launch = systemEnvironment();
    if (platform === "win32") { Object.assign(launch, selected(env, ["PATH"])); }
    else { Object.assign(launch, selected(env, ["TMPDIR", "TMP", "TEMP"])); }
    return { ...launch, ...selected(settings, vipsSettings) };
}

module.exports = { systemEnvironment, toolEnvironment };
