"use strict";
const { message } = require("../../core/messages.js");
const { OperationError } = require("../../core/errors.js");
const { issuesOf } = require("../../core/outcomes.js");

const PRIVATE_MODE = 0o700;
const WRITABLE_BY_OTHERS = 0o022;

function privateRoot(facts) {
    // eslint-disable-next-line no-bitwise -- POSIX permission bits are a mask.
    return facts && !(facts.mode & WRITABLE_BY_OTHERS);
}

function itemIdentity(ns, manager, path, type) {
    const facts = manager.attributesOfItemAtPathError(path, ns());
    if (!facts || facts.isNil()) { return null; }
    const get = (key) => facts.objectForKey(key);
    if (Number(get(ns.NSFileOwnerAccountID).unsignedIntValue) !== Number(ns.getuid()) ||
        ObjC.unwrap(get(ns.NSFileType)) !== type) { return null; }
    const device = ObjC.unwrap(get(ns.NSFileSystemNumber)?.stringValue);
    const inode = ObjC.unwrap(get(ns.NSFileSystemFileNumber)?.stringValue);
    const mode = Number(get(ns.NSFilePosixPermissions)?.unsignedIntValue);
    if (!device || !inode || !Number.isInteger(mode)) { return null; }
    return { key: `${device}:${inode}`, mode };
}

function foundation() {
    ObjC.import("Foundation");
    ObjC.bindFunction("getuid", ["unsigned int", []]);
    ObjC.bindFunction("mkdir", ["int", ["char *", "unsigned short"]]);
    ObjC.bindFunction("unlink", ["int", ["char *"]]);
    ObjC.bindFunction("rmdir", ["int", ["char *"]]);
    return $;
}

function reportFileCleanup(error, release) {
    try { release(); }
    catch (cleanup) {
        throw new OperationError(message("engineFileCleanupFailed"), {
            cause: error, issues: [...issuesOf(error, "setup"), ...issuesOf(cleanup, "cleanup")]
        });
    }
}

function writeEngine(ns, path, bundle, { fileIdentity, removeFolder }) {
    try {
        const expected = ns(bundle.source).dataUsingEncoding(ns.NSUTF8StringEncoding);
        if (!expected.writeToFileOptionsError(path, ns.NSDataWritingWithoutOverwriting, ns())) {
            throw new OperationError(message("engineFileWriteFailed"));
        }
        return { expected, original: fileIdentity() };
    } catch (error) {
        reportFileCleanup(error, removeFolder);
        throw error;
    }
}

function materializeEngine(bundle, temporaryDirectory) {
    const ns = foundation();
    const manager = ns.NSFileManager.defaultManager;
    const directory = (temporaryDirectory ?? String(ObjC.unwrap(manager.temporaryDirectory.path))).replace(/\/+$/u, "");
    const directoryIdentity = (path) => itemIdentity(ns, manager, path, "NSFileTypeDirectory");
    const root = directoryIdentity(directory);
    if (!privateRoot(root)) { throw new OperationError(message("engineDirectoryUnavailable")); }
    const folder = `${directory}/iftp-engine-${String(ObjC.unwrap(ns.NSUUID.UUID.UUIDString))}`;
    if (Number(ns.mkdir(folder, PRIVATE_MODE)) !== 0) { throw new OperationError(message("engineDirectoryUnavailable")); }
    const folderFacts = directoryIdentity(folder);
    if (!folderFacts || folderFacts.mode !== PRIVATE_MODE) { throw new OperationError(message("engineDirectoryUnavailable")); }

    const path = `${folder}/engine.cjs`;
    const folderMatches = () => {
        const currentRoot = directoryIdentity(directory);
        const currentFolder = directoryIdentity(folder);
        return currentRoot?.key === root.key && privateRoot(currentRoot) &&
            currentFolder?.key === folderFacts.key && currentFolder.mode === PRIVATE_MODE;
    };
    function removeFolder() {
        if (!folderMatches() || Number(ns.rmdir(folder)) !== 0) {
            throw new OperationError(message("engineFileCleanupFailed"));
        }
    }
    const fileIdentity = () => itemIdentity(ns, manager, path, "NSFileTypeRegular")?.key;
    const { expected, original } = writeEngine(ns, path, bundle, { fileIdentity, removeFolder });
    const checkIdentity = () => {
        if (!original || !folderMatches() || fileIdentity() !== original) {
            throw new OperationError(message("engineFileUnverified"));
        }
    };
    return {
        path, checkIdentity,
        verify() {
            checkIdentity();
            const data = ns.NSData.dataWithContentsOfFile(path);
            if (!data || data.isNil() || !data.isEqualToData(expected)) { throw new OperationError(message("engineFileUnverified")); }
            checkIdentity();
        },
        close() {
            checkIdentity();
            // Both calls are nonrecursive, so extra entries stay untouched.
            if (Number(ns.unlink(path)) !== 0) {
                throw new OperationError(message("engineFileCleanupFailed"));
            }
            removeFolder();
        }
    };
}

module.exports = { materializeEngine, reportFileCleanup };
