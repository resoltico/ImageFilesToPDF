"use strict";
const { message } = require("../../core/messages.js");
const { env } = require("node:process");
const path = require("node:path");
const { OperationError, UserCanceled } = require("../../core/errors.js");
const { helperSession } = require("../line-helper.js");
const { systemEnvironment } = require("../command-environment.js");
const { WINDOWS_DIRECTORY_LIMIT, windowsReply } = require("./helper-codec.js");
const { windowsHelperArgs } = require("./windows-helper.js");
const { windowsScratchPathProblem, windowsToolPath } = require("../path-syntax.js");
const { PATH_PROBLEM } = require("../../core/path-refusal.js");
const { setupDirectoryProblem, windowsPlatformProblem } = require("../../core/setup.js");
const { setupDirectoryError } = require("../filesystem-failure.js");
const { observeSetupDirectory } = require("../directory-components.js");
const COMMAND_PROTECTION_LIMIT_MS = 60000;
// Windows PowerShell can take longer to exit after EOF than the transport needs to drain an unexpected pipe closure.
const SHUTDOWN_LIMIT_MS = 5000;
const HRESULT_WIN32 = 0x80070000;
const WIN32_ERROR_RANGE = 0x10000;
const ERROR_PATH_NOT_FOUND = 3;
const ERROR_ACCESS_DENIED = 5;
const ENTRY_FAILURES = Object.freeze({
    2: PATH_PROBLEM.missing, [ERROR_PATH_NOT_FOUND]: PATH_PROBLEM.missing, [ERROR_ACCESS_DENIED]: PATH_PROBLEM.unreadable,
    32: PATH_PROBLEM.inUse, 33: PATH_PROBLEM.inUse, 267: PATH_PROBLEM.notDirectory
});

function win32ErrorCode(code) {
    // Managed filesystem exceptions carry HRESULT_FROM_WIN32; P/Invoke errors carry Win32 codes.
    const unsigned = code >>> 0; // eslint-disable-line no-bitwise -- Read the 32-bit HRESULT without its signed interpretation.
    const win32 = unsigned - HRESULT_WIN32;
    return win32 >= 0 && win32 < WIN32_ERROR_RANGE ? win32 : code;
}

function scratchCreationProblem({ scratchParent, code, diagnostic: detail }, variable) {
    const diagnostic = { code, message: detail };
    const nativeCode = win32ErrorCode(code);
    if (nativeCode === ERROR_ACCESS_DENIED) {
        return setupDirectoryError(diagnostic, variable, path.win32.resolve(scratchParent), "denied");
    }
    const observed = observeSetupDirectory(scratchParent);
    if (observed?.problem === PATH_PROBLEM.notDirectory) {
        return setupDirectoryError(diagnostic, variable, observed.component, "not-a-folder");
    }
    if (nativeCode === ERROR_PATH_NOT_FOUND && observed?.problem === PATH_PROBLEM.missing) {
        return setupDirectoryError(diagnostic, variable, observed.component, "missing");
    }
    return windowsPlatformProblem(diagnostic);
}

function temporaryPathIssue(variable, value) {
    if (!value) { return null; }
    const problem = value.trim() ? windowsScratchPathProblem(value) : "forbidden-character";
    return problem ? setupDirectoryProblem(variable, value, problem === "forbidden-character" ? "malformed-path" : problem) : null;
}

function temporaryDirectoryIssue() {
    // On Windows, libuv can restore TEMP from the parent if it is omitted.
    return temporaryPathIssue("TEMP", env.TEMP) ?? temporaryPathIssue("TMP", env.TMP) ??
        (env.TEMP === "" && !env.TMP ? setupDirectoryProblem("TEMP", "", "empty-path") : null);
}

function helperEnvironment() {
    const environment = systemEnvironment();
    if (environment.TMP === "") { delete environment.TMP; }
    // This child needs no persistent PowerShell module-discovery cache.
    return { ...environment, PSMODULEANALYSISCACHEPATH: "NUL" };
}

function expandDownloads(configured) {
    // Expand registry references in the engine's environment, not PowerShell's restricted environment.
    return configured && configured.replace(/%(?<name>[^%]+)%/gu, (reference, name) => env[name] ?? reference);
}

function windowsNative(commands) {
    const root = env.SystemRoot;
    if (!root || !/^[a-z]:[/\\]/iu.test(root)) { throw new OperationError(message("windowsSystemDirectoryUnavailable")); }
    const executable = path.win32.join(root, "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
    const scratchVariable = env.TMP ? "TMP" : "TEMP";
    const volumes = new Map();
    let native = null;
    let setup = null;

    function checkSetup() {
        setup ??= { issue: temporaryDirectoryIssue() };
        const { issue } = setup;
        if (issue) { throw new OperationError(issue.message, { issues: [issue] }); }
    }

    async function ask(type, values, options) {
        try {
            checkSetup();
            native ??= helperSession(executable, windowsHelperArgs(), {
                detached: false, validate: windowsReply, shutdownTimeoutMs: SHUTDOWN_LIMIT_MS,
                env: helperEnvironment()
            });
            const reply = await native.request({ type, ...values }, options);
            if (reply.scratchParent) { throw scratchCreationProblem(reply, scratchVariable); }
            return reply;
        } catch (error) {
            if (!["move", "releaseCommand"].includes(type) && commands.stopped()) { throw new UserCanceled(); }
            throw error;
        }
    }

    async function value(type, fields, options) {
        const reply = await ask(type, fields, options);
        if (reply.ok) { return reply.value; }
        throw new OperationError(message("windowsPlatformFactUnavailable", { type }), { diagnostic: reply });
    }

    async function entries(directory) {
        const reply = await ask("entries", { directory: windowsToolPath(directory) })
            .catch((error) => {
                if (error instanceof UserCanceled || error.issues?.length) { throw error; }
                throw windowsPlatformProblem({ message: error.message });
            });
        if (reply.ok && Array.isArray(reply.value) &&
            reply.value.every((entry) => typeof entry?.name === "string" && typeof entry.hidden === "boolean")) { return reply.value; }
        if (reply.refusal === WINDOWS_DIRECTORY_LIMIT) { return { kind: "too-large" }; }
        const kind = ENTRY_FAILURES[win32ErrorCode(reply.code)];
        if (kind) { return { kind }; }
        throw windowsPlatformProblem(reply);
    }

    return {
        checkSetup,
        async local(file) {
            const { root: drive } = path.win32.parse(file);
            const key = drive.toUpperCase();
            if (!volumes.has(key)) { volumes.set(key, value("volume", { root: key })); }
            return ["Fixed", "Removable"].includes(await volumes.get(key));
        },
        entries,
        hidden: (file) => value("hidden", { path: path.win32.toNamespacedPath(file) }),
        async addFileProblem(directory) {
            const reply = await ask("addFile", { path: windowsToolPath(directory) });
            if (reply.ok) { return null; }
            const problem = { 2: PATH_PROBLEM.missing, 3: PATH_PROBLEM.missing, 5: PATH_PROBLEM.notWritable,
                19: PATH_PROBLEM.readOnly, 32: PATH_PROBLEM.inUse, 33: PATH_PROBLEM.inUse }[reply.code];
            if (problem) { return problem; }
            throw Object.assign(new Error(message("windowsPlatformFactUnavailable", { type: "addFile" })), { diagnostic: reply });
        },
        downloads: () => value("downloads").then(expandDownloads),
        startTime: (pid) => value("startTime", { pid }),
        protectCommand: (pid) => value("protectCommand", { pid }, { timeoutMs: COMMAND_PROTECTION_LIMIT_MS }),
        releaseCommand: (pid) => value("releaseCommand", { pid }),
        hydrateCloudFile: (file) => value("hydrateCloudFile", { path: path.win32.toNamespacedPath(file) }),
        privateDirectory: (file) => value("privateDirectory", { path: path.win32.normalize(file) }),
        move: (from, to) => ask("move", { from: path.win32.toNamespacedPath(from), to: path.win32.toNamespacedPath(to) }),
        close() { return native?.close(); }
    };
}

module.exports = { windowsNative };
