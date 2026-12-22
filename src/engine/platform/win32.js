"use strict";
const { message } = require("../../core/messages.js");
const { env } = require("node:process");
const path = require("node:path");
const { OperationError, UserCanceled } = require("../../core/errors.js");
const { helperSession } = require("../line-helper.js");
const { WINDOWS_DIRECTORY_LIMIT, windowsReply } = require("./helper-codec.js");
const { windowsHelperArgs } = require("./windows-helper.js");
const { windowsToolPath } = require("../path-syntax.js");
const { PATH_PROBLEM } = require("../../core/path-refusal.js");
const COMMAND_PROTECTION_LIMIT_MS = 60000;
// Windows PowerShell can take longer to exit after EOF than the transport needs to drain an unexpected pipe closure.
const SHUTDOWN_LIMIT_MS = 5000;

function windowsNative(commands) {
    const root = env.SystemRoot;
    if (!root || !/^[a-z]:[/\\]/iu.test(root)) { throw new OperationError(message("windowsSystemDirectoryUnavailable")); }
    const executable = path.win32.join(root, "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
    const volumes = new Map();
    let native = null;

    async function ask(type, values, options) {
        try {
            native ??= helperSession(executable, windowsHelperArgs(), {
                detached: false, validate: windowsReply, shutdownTimeoutMs: SHUTDOWN_LIMIT_MS
            });
            return await native.request({ type, ...values }, options);
        } catch (error) {
            if (!["move", "releaseCommand"].includes(type) && commands.stopped()) { throw new UserCanceled(); }
            throw error;
        }
    }

    async function value(type, fields, options) {
        const reply = await ask(type, fields, options);
        if (reply.ok) { return reply.value; }
        if (reply.refusal === WINDOWS_DIRECTORY_LIMIT) { return { kind: "too-large" }; }
        throw new OperationError(message("windowsPlatformFactUnavailable", { type }), { diagnostic: reply });
    }

    return {
        async local(file) {
            const { root: drive } = path.win32.parse(file);
            const key = drive.toUpperCase();
            if (!volumes.has(key)) { volumes.set(key, value("volume", { root: key })); }
            return ["Fixed", "Removable"].includes(await volumes.get(key));
        },
        entries: (directory) => value("entries", { directory: windowsToolPath(directory) }),
        hidden: (file) => value("hidden", { path: path.win32.toNamespacedPath(file) }),
        async addFileProblem(directory) {
            const reply = await ask("addFile", { path: windowsToolPath(directory) });
            if (reply.ok) { return null; }
            const problem = { 2: PATH_PROBLEM.missing, 3: PATH_PROBLEM.missing, 5: PATH_PROBLEM.notWritable,
                19: PATH_PROBLEM.readOnly, 32: PATH_PROBLEM.inUse, 33: PATH_PROBLEM.inUse }[reply.code];
            if (problem) { return problem; }
            throw Object.assign(new Error(message("windowsPlatformFactUnavailable", { type: "addFile" })), { diagnostic: reply });
        },
        downloads: () => value("downloads"),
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
