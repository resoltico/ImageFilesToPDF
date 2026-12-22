"use strict";
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { Buffer } = require("node:buffer");
const { crc32 } = require("node:zlib");
const { env, platform } = require("node:process");
const { checkRequiredTools } = require("../backend/tool-check.js");
const { VIPSHEADER_PROBE_IMAGE, isVipsThumbnailUsable } = require("../backend/preflight.js");
const { WINDOWS, localPath, standardize, toolPath } = require("./paths.js");
const { nativePathProblem } = require("./filesystem-failure.js");
const { setupEnvironmentError } = require("./directory-components.js");
const { privateFacts, withVerifiedFile } = require("./file-access.js");
const { PathRefusal, PATH_PROBLEM } = require("../core/path-refusal.js");
const { isUserCanceled } = require("../core/errors.js");
const { SYSTEM_PATHS, SYSTEM_FRAGMENTS, searchDirectories } = require("../core/executable-search.js");

// A 1×1 thumbnail is tiny, but the PNG may carry an embedded ICC profile.
const MAX_THUMBNAIL_BYTES = 1_048_576;

function throwUnlessUnavailable(error) {
    if (isUserCanceled(error) || (!(error instanceof PathRefusal) && !nativePathProblem(error))) { throw error; }
}

function executableFile(value) {
    try {
        if (!path.isAbsolute(value) || WINDOWS && path.extname(value).toLowerCase() !== ".exe") {
            return { file: null, cause: "not-executable" };
        }
        const file = localPath(value);
        if (!fs.statSync(file).isFile()) { return { file: null, cause: "not-executable" }; }
        if (!WINDOWS) { fs.accessSync(file, fs.constants.X_OK); }
        return { file };
    } catch (error) {
        throwUnlessUnavailable(error);
        const missing = error instanceof PathRefusal ? error.problem === PATH_PROBLEM.missing : error.code === "ENOENT";
        return { file: null, cause: missing ? "missing" : "not-executable" };
    }
}

function inheritedSearch() {
    const search = WINDOWS ? Object.entries(env).find(([key]) => key.toUpperCase() === "PATH")?.[1] : env.PATH;
    const directories = (search ?? "").split(path.delimiter);
    return WINDOWS ? directories.map((entry) => entry.replace(/^"(?<directory>.*)"$/u, "$<directory>")) : directories;
}

function finderSearch() {
    function read(file) {
        try { return fs.lstatSync(file).isFile() ? fs.readFileSync(file, "utf8") : null; }
        catch (error) { throwUnlessUnavailable(error); return null; }
    }
    let names = [];
    try { names = fs.readdirSync(SYSTEM_FRAGMENTS); }
    catch (error) { throwUnlessUnavailable(error); }
    const fragments = Object.fromEntries(names.map((name) => [name, read(path.join(SYSTEM_FRAGMENTS, name))]));
    return searchDirectories({ systemPaths: { defaults: read(SYSTEM_PATHS), fragments } });
}

function locate(name, directories, toolPaths) {
    if (toolPaths && Object.hasOwn(toolPaths, name)) {
        const chosen = toolPaths[name];
        return { ...executableFile(chosen), override: { path: chosen } };
    }
    const variable = `IMAGE_FILES_TO_PDF_${name.toUpperCase()}`;
    if (!toolPaths && Object.hasOwn(env, variable)) {
        const value = env[variable];
        return { ...executableFile(value), override: { variable, value } };
    }
    const filename = WINDOWS ? `${name}.exe` : name;
    let missing = true;
    for (const directory of directories.filter((entry) => path.isAbsolute(entry))) {
        const found = executableFile(path.join(directory, filename));
        if (found.file) { return found; }
        if (found.cause === "not-executable") { missing = false; }
    }
    return { file: null, cause: missing ? "missing" : "not-executable" };
}

function tempFailure(error, folder) {
    const available = WINDOWS ? ["TEMP", "TMP"] : ["TMPDIR", "TMP", "TEMP"];
    const variable = available.find((name) => env[name]) ?? available[0];
    return setupEnvironmentError(error, variable, folder);
}

async function thumbnailUsable(file) {
    try {
        if (!fs.lstatSync(file).isFile()) { return false; }
        return await withVerifiedFile(file, privateFacts, "setup", async (input, opened) => {
            const size = Number(opened.size);
            if (size > MAX_THUMBNAIL_BYTES) { return false; }
            const bytes = Buffer.alloc(size);
            const { bytesRead } = await input.read(bytes);
            return isVipsThumbnailUsable(bytes.subarray(0, bytesRead), crc32);
        });
    } catch (error) {
        throwUnlessUnavailable(error);
        return false;
    }
}

function sampleDirectory(folder) {
    try { return fs.mkdtempDisposableSync(path.join(folder, "iftp-check-")); }
    catch (error) { throw tempFailure(error, folder); }
}

async function withSample(inspect) {
    const folder = os.tmpdir();
    const directory = sampleDirectory(folder);
    let retained = false;
    try {
        const input = standardize(path.join(directory.path, "test é.png"));
        const output = standardize(path.join(directory.path, "output.png"));
        try { fs.writeFileSync(input, Buffer.from(VIPSHEADER_PROBE_IMAGE, "base64"), { flag: "wx", mode: 0o600 }); }
        catch (error) { throw tempFailure(error, folder); }
        return await inspect({ input: toolPath(input), output: toolPath(output),
            thumbnailUsable: () => thumbnailUsable(output),
            retain() { retained = true; } });
    } finally { if (!retained) { directory.remove(); } }
}

function checkTools(commands, toolPaths, capability) {
    const directories = toolPaths ? finderSearch() : inheritedSearch();
    return checkRequiredTools({ platform, checkpoint: commands.checkpoint, locate: (name) => locate(name, directories, toolPaths), run: commands.request, withSample }, capability);
}
module.exports = { checkTools };
