"use strict";
const os = require("node:os");
const path = require("node:path");
const fs = require("node:fs");
const { env, platform } = require("node:process");
const { OperationError } = require("../core/errors.js");
const { message } = require("../core/messages.js");
const { standardize } = require("./paths.js");
const { absoluteOr } = require("./platform/linux-paths.js");
const { linuxDownloads } = require("./platform/linux.js");
const { DATA_FOLDER, STATE_FOLDER } = require("../core/data-locations.js");

const { setupEnvironmentError } = require("./directory-components.js");
const { isDriveAbsolute } = require("./path-syntax.js");
function workspaceRoot(home) {
    if (platform === "win32") {
        if (!isDriveAbsolute(env.LOCALAPPDATA ?? "")) { throw new OperationError(message("workspaceLocalAppDataUnavailable")); }
        return standardize(path.join(env.LOCALAPPDATA, DATA_FOLDER, "Workspaces"));
    }
    if (platform === "darwin") { return standardize(path.join(home, "Library", "Application Support", DATA_FOLDER, "Workspaces")); }
    const base = absoluteOr(env.XDG_STATE_HOME, path.join(home, ".local", "state"));
    return standardize(path.join(base, STATE_FOLDER, "workspaces"));
}

function posixDownloads(home) {
    return platform === "darwin" ? path.join(home, "Downloads") : linuxDownloads(home);
}

async function downloadsDirectory(files, windows, home) {
    const configured = windows ? await windows.downloads() : posixDownloads(home);
    const absolute = windows ? isDriveAbsolute(configured ?? "") : typeof configured === "string" && path.posix.isAbsolute(configured);
    if (!absolute) { return null; }
    try {
        const directory = standardize(fs.realpathSync.native(configured));
        return files.checked(directory).kind === "directory" ? `${directory}/` : null;
    } catch (error) {
        if (error.code === "ENOENT" || error.code === "ENOTDIR") { return null; }
        throw error;
    }
}

function checkedHome(home) {
    try { return fs.realpathSync.native(home); }
    catch (error) { throw setupEnvironmentError(error, "HOME", home); }
}

function workspaceVariable() {
    if (platform === "win32") { return "LOCALAPPDATA"; }
    return platform === "linux" && path.posix.isAbsolute(env.XDG_STATE_HOME ?? "") ? "XDG_STATE_HOME" : "HOME";
}

function locations(files, windows) {
    const home = platform === "win32" ? os.homedir() : checkedHome(os.homedir());
    const variable = workspaceVariable();
    return { root: workspaceRoot(home), variable, value: env[variable] ?? home,
        downloads: () => downloadsDirectory(files, windows, home) };
}

module.exports = { locations };
