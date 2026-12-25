"use strict";
const { message: wording } = require("../core/messages.js");
const fs = require("node:fs");
const { createHash, randomUUID } = require("node:crypto");
const { getuid, pid, platform, kill } = require("node:process");
const { OperationError, isUserCanceled } = require("../core/errors.js");
const { issuesOf, ISSUE } = require("../core/outcomes.js");
const { WORKSPACE_PREFIX, retentionMarker, fileForRetentionMarker, isRetentionMarker, isWorkspaceName, validWorkspaceOwner } = require("../core/workspaces.js");
const { basename, dirname } = require("../core/paths.js");
const { standardize } = require("./paths.js");
const { nativePathProblem } = require("./filesystem-failure.js");
const { identity, BIGINT } = require("./filesystem.js");
const { locations } = require("./workspace-locations.js");
const { setupEnvironmentError } = require("./directory-components.js");
const { MAC_PS } = require("../core/system-executables.js");
const { UNSUPPORTED_JOURNAL, readJournal, writeNew, updateJournal, replaceUnreadableJournal, rememberStaging, forgetStaging } = require("./workspace-journal.js");

const TAG = "image-files-to-pdf-workspace";
const OWNER = "owner.json";
const IN_FLIGHT = "command-in-flight";
const PDF_IN_FLIGHT = "pdf-in-flight";
const OWNER_LIMIT = 4096;
const PROC_NAME_DELIMITER_LENGTH = 2;
const PROC_START_INDEX = 19;
const GROUP_AND_OTHER = 0o077n;
const NO_PERMISSIONS = 0n;
const SINGLE_LINK = 1n;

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

function present(file) { return Boolean(fs.lstatSync(file, { throwIfNoEntry: false })); }

function ownerOfMarker(file) {
    const stats = fs.lstatSync(file, BIGINT);
    return stats.isFile() && stats.nlink === SINGLE_LINK && stats.size <= BigInt(OWNER_LIMIT) ? fs.readFileSync(file, "utf8") : null;
}

function ownerAt(file) {
    return JSON.parse(ownerOfMarker(file));
}

const ADOPTION = /^adopt-(?<pid>[1-9]\d{0,9})-(?<start>[a-f0-9]{64})-[a-f0-9-]{36}$/u;
const fingerprint = (started) => createHash("sha256").update(started).digest("hex");

async function canAdopt(directory, owner, { commands, windows }) {
    const adoption = ADOPTION.exec(basename(directory))?.groups;
    const ownerPid = adoption ? Number(adoption.pid) : owner.pid;
    const started = await processStart(ownerPid, commands, windows);
    if (started === undefined) { return false; }
    if (started === null) { return true; }
    return adoption ? fingerprint(started) !== adoption.start : started !== owner.started;
}

function readRecovery(directory) {
    const diagnostics = [], journals = [];
    const entries = fs.readdirSync(directory);
    for (const marker of entries.filter(isRetentionMarker)) {
        try {
            const journal = readJournal(directory, marker);
            if (journal) { journals.push({ marker, journal }); }
        } catch (error) {
            if (!(error instanceof OperationError)) { throw error; }
            if (error.evidence === UNSUPPORTED_JOURNAL) {
                return { unsupported: true, diagnostics: issuesOf(error, "recovery") };
            }
            journals.push({ marker, journal: null });
        }
    }
    const known = new Set(journals.map(({ marker, journal }) => journal?.file ?? fileForRetentionMarker(marker)));
    for (const file of entries.filter((entry) => isRetentionMarker(retentionMarker(entry)) && !known.has(entry))) {
        journals.push({ marker: retentionMarker(file), journal: null });
    }
    return { journals, diagnostics };
}

async function reclaimCandidate(directory, ports, files) {
    const { commands, inspect, windows, root } = ports;
    try {
        const stat = inspect(directory);
        const id = identity(stat);
        if (windows && files.checked(directory).kind !== "directory") { return null; }
        const owner = ownerAt(`${directory}/${OWNER}`);
        if (owner?.format !== TAG || !validWorkspaceOwner(owner) || owner.identity !== id) { return null; }
        if (!await canAdopt(directory, owner, ports)) { return null; }
        const { journals, diagnostics, unsupported } = readRecovery(directory);
        if (unsupported) { return { diagnostics }; }
        const started = await processStart(pid, commands, windows);
        if (!started || identity(inspect(directory)) !== id) { return null; }
        // This name makes the new owner visible as part of the one atomic rename.
        const adopted = `${root}/adopt-${pid}-${fingerprint(started)}-${randomUUID()}`;
        fs.renameSync(directory, adopted);
        if (identity(inspect(adopted)) !== id) { return null; }
        return { directory: adopted, id, journals, diagnostics };
    } catch (error) {
        if (!(error instanceof OperationError) && !(error instanceof SyntaxError) &&
            !nativePathProblem(error) && !["ENOTEMPTY", "EROFS"].includes(error?.code)) { throw error; }
        return null;
    }
}

function guardWriters(currentWorkspace, marker = IN_FLIGHT) {
    const states = new WeakMap();
    return async (argv, request) => {
        const current = currentWorkspace();
        if (!current) { throw new OperationError(wording("workspaceOwnershipUnknown")); }
        const state = states.get(current) ?? { writers: 0, unsettled: false };
        states.set(current, state);
        const guard = `${current.directory}/${marker}`;
        if (state.writers === 0 && !state.unsettled) { writeNew(guard, "Writer settlement has not been acknowledged.\n"); }
        state.writers += 1;
        try {
            const result = await request(argv);
            if (result?.settlement === "uncertain") { state.unsettled = true; }
            return result;
        } catch (error) {
            if (Object(error).settlement === "uncertain") { state.unsettled = true; }
            throw error;
        } finally {
            state.writers -= 1;
            // Keep the guard across a crash or uncertain native settlement.
            if (state.writers === 0 && !state.unsettled) { fs.unlinkSync(guard); }
        }
    };
}

function hasJournalStages(directory, marker) {
    return Boolean(readJournal(directory, marker)?.staging.length);
}

function confirmedJournal({ validationPending, ...record }) {
    if (!validationPending) { throw new Error("Only an unvalidated document can be confirmed."); }
    return record;
}

function decidedDiscard(record, discarded) {
    // A dead writer may leave a conclusively damaged file before validation.
    const next = { ...record, discarded };
    delete next.validationPending;
    return next;
}

function retireAdoptedJournal(directory, marker) {
    if (hasJournalStages(directory, marker)) { return false; }
    fs.rmSync(`${directory}/${marker}`, { force: true });
    return true;
}

async function handleAdoption({ directory, id, journals, diagnostics }, { inspect, recover, activateAdoption }) {
    if (identity(inspect(directory)) !== id) { return diagnostics; }
    const activation = activateAdoption(directory, id);
    let release = diagnostics.length === 0;
    try {
        if (journals.length > 0) {
            [IN_FLIGHT, PDF_IN_FLIGHT].forEach((marker) => fs.rmSync(`${directory}/${marker}`, { force: true }));
        }
        for (const { marker, journal } of journals) {
            activation.select(marker);
            const result = await recover(directory, journal, marker);
            diagnostics.push(...result.diagnostics);
            if (identity(inspect(directory)) !== id) { return diagnostics; }
            if (!result.release || !retireAdoptedJournal(directory, marker)) { release = false; }
        }
        if (release) { fs.rmSync(directory, { recursive: true }); }
        return diagnostics;
    } finally { activation.restore(); }
}

async function reclaimWorkspaces(root, files, ports) {
    const diagnostics = [];
    const bound = { ...ports, root };
    for (const name of fs.readdirSync(root).filter((entry) => isWorkspaceName(entry) || ADOPTION.test(entry))) {
        const candidate = await reclaimCandidate(`${root}/${name}`, bound, files);
        if (candidate) { diagnostics.push(...candidate.directory ? await handleAdoption(candidate, ports) : candidate.diagnostics); }
    }
    return diagnostics;
}

function writeWorkspaceFile(current, file, text) {
    const marker = isRetentionMarker(basename(file)) ? basename(file) : "";
    if (marker && dirname(file) !== `${current?.directory}/`) { throw new OperationError(wording("workspaceOwnershipUnknown")); }
    try { writeNew(file, text); }
    catch (error) {
        if (error.code !== "EEXIST" || ownerOfMarker(file) !== text) { throw error; }
    }
    if (marker) { current.marker = marker; }
}

async function openWorkspaceRoot(files, windows) {
    const { root, downloads, variable, value } = locations(files, windows);
    try { await createPrivateRoot(files, windows, root); }
    catch (error) {
        if (error instanceof OperationError) { throw error; }
        throw setupEnvironmentError(error, variable, value);
    }
    return { root, downloads };
}

async function workspaceStore(files, commands, windows) {
    const { root, downloads } = await openWorkspaceRoot(files, windows);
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
        if (identity(inspect(directory)) !== expected || (present(`${directory}/${IN_FLIGHT}`) || present(`${directory}/${PDF_IN_FLIGHT}`)) || fs.readdirSync(directory).some(isRetentionMarker)) {
            throw new OperationError(wording("workspaceUnsafeRemoval"));
        }
        fs.rmSync(directory, { recursive: true });
    }
    const writeJournal = (change) => updateJournal(current?.directory, change, current?.marker);
    function activateAdoption(directory, id) {
        const previous = current;
        current = { directory, id };
        return { select: (marker) => { current.marker = marker; }, restore: () => { current = previous; } };
    }

    return {
        downloads,
        entries: (directory) => fs.readdirSync(directory),
        write: (file, text) => writeWorkspaceFile(current, file, text),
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
        reclaim: (recover) => reclaimWorkspaces(root, files, { commands, inspect, windows, recover, activateAdoption }),
        rememberClaim(claim, recovery) { writeJournal((record) => ({ ...record, [recovery ? "recoveryClaim" : "claim"]: claim })); },
        rememberPublished: (path, original, publicCopy, volumeUUID = null) =>
            writeJournal((record) => ({ ...record, published: { path, original, publicCopy, volumeUUID } })),
        rememberDiscarded: (discarded) => writeJournal((record) => decidedDiscard(record, discarded)),
        rememberValidated: () => writeJournal(confirmedJournal),
        replaceJournal(marker, record) {
            if (current?.marker !== marker) { throw new OperationError(wording("workspaceOwnershipUnknown")); }
            replaceUnreadableJournal(current.directory, marker, record);
        },
        rememberStaging(area) { writeJournal((record) => rememberStaging(record, area)); },
        hasPendingStaging(marker) { return hasJournalStages(current.directory, marker); },
        forgetStaging(area) { writeJournal((record) => forgetStaging(record, area)); },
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
