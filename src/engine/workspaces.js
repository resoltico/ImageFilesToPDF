"use strict";
const { message: wording } = require("../core/messages.js");
const fs = require("node:fs");
const { getuid, pid, platform, kill } = require("node:process");
const { OperationError, isUserCanceled } = require("../core/errors.js");
const { issuesOf, ISSUE } = require("../core/outcomes.js");
const { WORKSPACE_PREFIX, isWorkspaceName, validWorkspaceOwner } = require("../core/workspaces.js");
const { dirname } = require("../core/paths.js");
const { standardize, nativePathProblem } = require("./paths.js");
const { identity, BIGINT } = require("./filesystem.js");
const { locations } = require("./workspace-locations.js");
const { MAC_PS } = require("./executables.js");

const TAG = "image-files-to-pdf-workspace";
const OWNER = "owner.json";
const IN_FLIGHT = "command-in-flight";
const RETAIN = "retain";
const PDF_IN_FLIGHT = "pdf-in-flight";
const OWNER_LIMIT = 4096;
const PROC_NAME_DELIMITER_LENGTH = 2;
const PROC_START_INDEX = 19;
const GROUP_AND_OTHER = 0o077n;
const NO_PERMISSIONS = 0n;
const SINGLE_LINK = 1n;
const PRIVATE_FILE_MODE = 0o600;

async function processStart(owner, commands, windows) {
    try {
        kill(owner, 0);
        if (windows) { return await windows.startTime(owner); }
        if (platform === "linux") {
            const stat = fs.readFileSync(`/proc/${owner}/stat`, "utf8");
            // The process name is parenthesized and can itself contain a closing parenthesis.
            const ticks = stat.slice(stat.lastIndexOf(")") + PROC_NAME_DELIMITER_LENGTH).split(" ").at(PROC_START_INDEX);
            const boot = fs.readFileSync("/proc/sys/kernel/random/boot_id", "utf8").trim();
            return /^\d+$/u.test(ticks) && boot ? `${boot}:${ticks}` : undefined;
        }
        const snapshot = await commands.request([MAC_PS, "-p", String(owner), "-o", "lstart="]);
        return snapshot.status === 0 && !snapshot.error && snapshot.stdout.trim() ? snapshot.stdout.trim() : undefined;
    } catch (error) {
        if (isUserCanceled(error)) { throw error; }
        return error.code === "ESRCH" ? null : undefined;
    }
}

function privateMode(stats) {
    // eslint-disable-next-line no-bitwise -- File mode bits are independent.
    return stats.uid === BigInt(getuid()) && (stats.mode & GROUP_AND_OTHER) === NO_PERMISSIONS;
}

function createParent(files, folder) {
    try {
        if (files.checked(folder).kind !== "directory") { throw new OperationError(wording("workspaceParentUnverified")); }
    } catch (error) {
        if (error.code !== "ENOENT") { throw error; }
        const parent = dirname(folder.replace(/(?<=.)\/$/u, ""));
        if (parent === folder || !parent) { throw new OperationError(wording("workspaceParentUnverified"), { cause: error }); }
        createParent(files, parent);
        try { fs.mkdirSync(folder, { mode: 0o700 }); }
        catch (failure) { if (failure.code !== "EEXIST") { throw failure; } }
        if (files.checked(folder).kind !== "directory") { throw new OperationError(wording("workspaceParentUnverified")); }
    }
}

async function createPrivateRoot(files, windows, root) {
    if (windows && !await windows.local(root)) { throw new OperationError(wording("workspaceParentUnverified")); }
    createParent(files, dirname(root));
    if (windows) { await windows.privateDirectory(root); }
    else {
        try { fs.mkdirSync(root, { mode: 0o700 }); }
        catch (error) { if (error.code !== "EEXIST") { throw error; } }
    }
    const found = files.checked(root);
    if (found.kind !== "directory" || !found.identity) { throw new OperationError(wording("workspaceStorageUnverified")); }
    if (!windows && !privateMode(found.stats)) { throw new OperationError(wording("workspaceStorageNotPrivate")); }
    return root;
}

function writeNew(file, text) {
    const fd = fs.openSync(file, "wx", PRIVATE_FILE_MODE);
    try { fs.writeFileSync(fd, text, "utf8"); fs.fsyncSync(fd); }
    finally { fs.closeSync(fd); }
}

function present(file) { return Boolean(fs.lstatSync(file, { throwIfNoEntry: false })); }

function ownerOfMarker(file) {
    const stats = fs.lstatSync(file, BIGINT);
    return stats.isFile() && stats.nlink === SINGLE_LINK && stats.size <= BigInt(OWNER_LIMIT) ? fs.readFileSync(file, "utf8") : null;
}

function ownerAt(file) {
    return JSON.parse(ownerOfMarker(file));
}

function hasRetainedPdf(directory) {
    if (!present(`${directory}/${RETAIN}`)) { return false; }
    return fs.readdirSync(directory).some((name) => {
        if (!name.endsWith(".pdf")) { return false; }
        const stats = fs.lstatSync(`${directory}/${name}`);
        return stats.isFile() && stats.size > 0;
    });
}
async function reclaimCandidate(directory, { commands, inspect, windows }, files) {
    try {
        const stat = inspect(directory);
        if (windows && files.checked(directory).kind !== "directory") { return; }
        const owner = ownerAt(`${directory}/${OWNER}`);
        if (owner?.format !== TAG || !validWorkspaceOwner(owner) || owner.identity !== identity(stat)) { return; }
        const started = await processStart(owner.pid, commands, windows);
        if (started === undefined || started === owner.started) { return; }
        if (identity(inspect(directory)) === owner.identity && !hasRetainedPdf(directory)) { fs.rmSync(directory, { recursive: true }); }
    } catch (error) {
        // A later run cannot establish ownership from an unreadable workspace.
        if (!(error instanceof OperationError) && !(error instanceof SyntaxError) &&
            !nativePathProblem(error) && !["EBUSY", "ENOTEMPTY", "EROFS"].includes(error?.code)) { throw error; }
    }
}

function guardWriters(currentWorkspace, marker = IN_FLIGHT) {
    const state = { writers: 0, unsettled: false };
    const uncertain = () => { state.unsettled = true; };
    return async (argv, request) => {
        const current = currentWorkspace();
        if (!current) { throw new OperationError(wording("workspaceOwnershipUnknown")); }
        const guard = `${current.directory}/${marker}`;
        if (state.writers === 0 && !state.unsettled) { writeNew(guard, "Writer settlement has not been acknowledged.\n"); }
        state.writers += 1;
        try {
            const result = await request(argv);
            if (result?.settlement === "uncertain") { uncertain(); }
            return result;
        } catch (error) {
            uncertain();
            throw error;
        } finally {
            state.writers -= 1;
            // Keep the guard across a crash or uncertain native settlement.
            if (state.writers === 0 && !state.unsettled) { fs.unlinkSync(guard); }
        }
    };
}

async function workspaceStore(files, commands, windows) {
    const { root, downloads } = locations(files, windows);
    await createPrivateRoot(files, windows, root);
    const rootIdentity = identity(fs.lstatSync(root, BIGINT));
    let current = null;
    const pdf = { path: null };
    const guardPdf = guardWriters(() => current, PDF_IN_FLIGHT);
    function inspect(directory) {
        // Callers supply either a directory created below root or a direct child selected by reclaim.
        if (rootIdentity !== identity(fs.lstatSync(root, BIGINT))) {
            throw new OperationError(wording("workspaceNamespaceChanged"));
        }
        const stats = fs.lstatSync(directory, BIGINT);
        if (!stats.isDirectory() || (!windows && !privateMode(stats))) { throw new OperationError(wording("workspaceNotPrivate")); }
        return stats;
    }
    function release(directory, expected) {
        if (identity(inspect(directory)) !== expected || (present(`${directory}/${IN_FLIGHT}`) || present(`${directory}/${PDF_IN_FLIGHT}`)) || present(`${directory}/${RETAIN}`)) {
            throw new OperationError(wording("workspaceUnsafeRemoval"));
        }
        fs.rmSync(directory, { recursive: true });
    }
    return {
        downloads,
        entries: (directory) => fs.readdirSync(directory),
        write(file, text) {
            try { writeNew(file, text); }
            catch (error) {
                if (error.code !== "EEXIST" || ownerOfMarker(file) !== text) { throw error; }
            }
        },
        remove: (file) => fs.unlinkSync(file),
        async create() {
            const started = await processStart(pid, commands, windows);
            if (!started) { throw new OperationError(wording("workspaceOwnerUnknown")); }
            const directory = standardize(fs.mkdtempSync(`${root}/${WORKSPACE_PREFIX}`));
            const id = identity(inspect(directory));
            if (!id) { throw new OperationError(wording("workspaceIdentityUnverified")); }
            writeNew(`${directory}/${OWNER}`, JSON.stringify({ format: TAG, identity: id, pid, started }));
            current = { directory, id };
            return directory;
        },
        removeWorkspace(directory) {
            try {
                if (current?.directory !== directory) { throw new OperationError(wording("workspaceOwnershipUnknown")); }
                release(directory, current.id);
                current = null;
                return { state: "removed" };
            } catch (error) {
                const [issue] = issuesOf(error, "cleanup");
                return { state: "failed", issue: { ...issue, code: ISSUE.cleanup, diagnostic: { path: directory, message: error.message } } };
            }
        },
        async reclaim() {
            const ports = { commands, inspect, windows };
            for (const name of fs.readdirSync(root).filter(isWorkspaceName)) {
                await reclaimCandidate(`${root}/${name}`, ports, files);
            }
            return [];
        },
        async writePdf(path, write) {
            if (pdf.path) { throw new OperationError(wording("workspaceWriterMayBeActive")); }
            pdf.path = path;
            const result = await guardPdf([], write);
            Object.assign(pdf, { path: null });
            return result;
        },
        canReleaseFiles(path) {
            return !current || (!pdf.path || path !== pdf.path) && !present(`${current.directory}/${IN_FLIGHT}`);
        },
        command: guardWriters(() => current)
    };
}

module.exports = { workspaceStore };
