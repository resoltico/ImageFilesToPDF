"use strict";
const { message } = require("../core/messages.js");
const { OperationError } = require("../core/errors.js");
const { issuesOf } = require("../core/outcomes.js");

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

function reportFileCleanup(error, release, messageId) {
    try { release(); }
    catch (cleanup) {
        throw new OperationError(message(messageId), {
            cause: error, issues: [...issuesOf(error, "setup"), ...issuesOf(cleanup, "cleanup")]
        });
    }
}

function writeFile(ns, path, source, { fileIdentity, removeFolder, messages }) {
    try {
        const expected = ns(source()).dataUsingEncoding(ns.NSUTF8StringEncoding);
        if (!expected.writeToFileOptionsError(path, ns.NSDataWritingWithoutOverwriting, ns())) {
            throw new OperationError(message(messages.write));
        }
        return { expected, original: fileIdentity() };
    } catch (error) {
        reportFileCleanup(error, removeFolder, messages.cleanup);
        throw error;
    }
}

function materializePrivateFile(source, { folderPrefix, filename, messages }, temporaryDirectory) {
    const ns = foundation();
    const manager = ns.NSFileManager.defaultManager;
    const directory = (temporaryDirectory ?? String(ObjC.unwrap(manager.temporaryDirectory.path))).replace(/\/+$/u, "");
    const directoryIdentity = (path) => itemIdentity(ns, manager, path, "NSFileTypeDirectory");
    const root = directoryIdentity(directory);
    if (!privateRoot(root)) { throw new OperationError(message(messages.directory)); }
    const folder = `${directory}/${folderPrefix}${String(ObjC.unwrap(ns.NSUUID.UUID.UUIDString))}`;
    if (Number(ns.mkdir(folder, PRIVATE_MODE)) !== 0) { throw new OperationError(message(messages.directory)); }
    const folderFacts = directoryIdentity(folder);
    if (!folderFacts || folderFacts.mode !== PRIVATE_MODE) { throw new OperationError(message(messages.directory)); }

    const path = `${folder}/${filename}`;
    const folderMatches = () => {
        const currentRoot = directoryIdentity(directory);
        const currentFolder = directoryIdentity(folder);
        return currentRoot?.key === root.key && privateRoot(currentRoot) &&
            currentFolder?.key === folderFacts.key && currentFolder.mode === PRIVATE_MODE;
    };
    function removeFolder() {
        if (!folderMatches() || Number(ns.rmdir(folder)) !== 0) {
            throw new OperationError(message(messages.cleanup));
        }
    }
    const fileIdentity = () => itemIdentity(ns, manager, path, "NSFileTypeRegular")?.key;
    const { expected, original } = writeFile(ns, path, source, { fileIdentity, removeFolder, messages });
    const checkIdentity = () => {
        if (!original || !folderMatches() || fileIdentity() !== original) {
            throw new OperationError(message(messages.verify));
        }
    };
    function checkBytes(data) {
        if (!data || data.isNil() || !data.isEqualToData(expected)) {
            throw new OperationError(message(messages.verify));
        }
        checkIdentity();
    }
    function close() {
        checkIdentity();
        // Both calls are nonrecursive, so extra entries stay untouched.
        if (Number(ns.unlink(path)) !== 0) {
            throw new OperationError(message(messages.cleanup));
        }
        removeFolder();
    }
    return {
        path, checkIdentity, close,
        verify() {
            checkIdentity();
            checkBytes(ns.NSData.dataWithContentsOfFile(path));
        },
        openUnlinked() {
            let handle = null;
            try {
                try {
                    checkIdentity();
                    const reader = ns.NSFileHandle.fileHandleForReadingAtPath(path);
                    if (!reader || reader.isNil()) { throw new OperationError(message(messages.verify)); }
                    handle = reader;
                    // Compare the descriptor the child will read, rather than a second path lookup.
                    checkBytes(handle.readDataOfLength(Number(expected.length) + 1));
                    handle.seekToFileOffset(0);
                } catch (error) {
                    reportFileCleanup(error, close, messages.cleanup);
                    throw error;
                }
                close();
                return handle;
            } catch (error) {
                if (handle) {
                    // eslint-disable-next-line no-unused-expressions -- Native zero-argument method.
                    reportFileCleanup(error, () => { handle.closeFile; }, messages.cleanup);
                }
                throw error;
            }
        }
    };
}

const FINDER_SCRIPT = {
    folderPrefix: "iftp-ui-",
    filename: "finder.jxa",
    messages: {
        directory: "finderScriptDirectoryUnavailable",
        write: "finderScriptWriteFailed",
        verify: "finderScriptUnverified",
        cleanup: "finderScriptCleanupFailed"
    }
};

function openFinderScript(source) {
    return materializePrivateFile(() => source, FINDER_SCRIPT).openUnlinked();
}

module.exports = { materializePrivateFile, openFinderScript, reportFileCleanup };
