"use strict";
const { helperSession } = require("../line-helper.js");
const { MAC_OSASCRIPT } = require("../../core/system-executables.js");
const { systemEnvironment } = require("../command-environment.js");

const HELPER = `
ObjC.import("Foundation");
ObjC.bindFunction("getchar", ["int", []]);
ObjC.bindFunction("puts", ["int", ["char *"]]);
ObjC.bindFunction("fflush", ["int", ["void *"]]);
ObjC.bindFunction("__error", ["int *", []]);
ObjC.bindFunction("strerror", ["char *", ["int"]]);
ObjC.bindFunction("renamex_np", ["int", ["char *", "char *", "unsigned int"]]);
function facts(path) {
    const url = $.NSURL.fileURLWithPath($(path));
    const values = url.resourceValuesForKeysError($([$.NSURLIsPackageKey, $.NSURLIsAliasFileKey, $.NSURLIsHiddenKey]), Ref());
    if (!values || values.isNil()) return null;
    const property = (key) => ObjC.unwrap(values.objectForKey(key));
    return { package: property($.NSURLIsPackageKey), alias: property($.NSURLIsAliasFileKey), hidden: property($.NSURLIsHiddenKey) };
}
function filesystem(path) {
    ObjC.import("AppKit");
    const type = Ref();
    const found = $.NSWorkspace.sharedWorkspace.getFileSystemInfoForPathIsRemovableIsWritableIsUnmountableDescriptionType(
        $(path), null, null, null, null, type);
    return found ? ObjC.unwrap(type[0]) : null;
}
function answer(request) {
    if (request.type === "packages") return request.paths.map(facts);
    if (request.type === "filesystem") return filesystem(request.path);
    if (request.type === "volumeIdentity") {
        const url = $.NSURL.fileURLWithPath($(request.path));
        const values = url.resourceValuesForKeysError($([$.NSURLVolumeUUIDStringKey, $.NSURLIsVolumeKey]), Ref());
        if (!values || values.isNil()) return null;
        const uuid = ObjC.unwrap(values.objectForKey($.NSURLVolumeUUIDStringKey));
        const root = ObjC.unwrap(values.objectForKey($.NSURLIsVolumeKey));
        return uuid && typeof root === "boolean" ? { uuid, root } : null;
    }
    if (request.type === "renameExclusive") {
        const status = Number($.renamex_np(request.from, request.to, 4));
        const errno = status === 0 ? 0 : Number($.__error()[0]);
        return status === 0 ? { status, errno } : { status, errno, message: String($.strerror(errno)) };
    }
    throw new Error("Unknown macOS helper request.");
}
function run() {
    let line = "";
    for (;;) {
        const byte = Number($.getchar());
        if (byte === -1) return;
        if (byte === 10) {
            $.puts(JSON.stringify(answer(JSON.parse(line))));
            $.fflush(null);
            line = "";
        } else {
            line += String.fromCharCode(byte);
        }
    }
}
`;

const PACKAGE_BATCH = 128;

function validate(reply, request) {
    if (request.type === "packages" && Array.isArray(reply) && reply.length === request.paths.length) { return reply; }
    if (request.type === "filesystem" && (reply === null || typeof reply === "string")) { return reply; }
    if (request.type === "volumeIdentity" &&
        (reply === null || typeof reply.uuid === "string" && reply.uuid.length > 0 && typeof reply.root === "boolean")) { return reply; }
    if (request.type === "renameExclusive" && [0, -1].includes(reply?.status) && Number.isInteger(reply.errno)) { return reply; }
    throw new Error("The macOS helper returned an incomplete or invalid response.");
}

function darwinHelper() {
    let native = null;
    function ask(request) {
        native ??= helperSession(MAC_OSASCRIPT, ["-l", "JavaScript", "-e", HELPER],
            { detached: true, ascii: true, validate, env: systemEnvironment() });
        return native.request(request);
    }
    return {
        async request(request) {
            if (request.type !== "packages" || request.paths.length <= PACKAGE_BATCH) { return ask(request); }
            const facts = [];
            for (let offset = 0; offset < request.paths.length; offset += PACKAGE_BATCH) {
                facts.push(...await ask({ type: "packages", paths: request.paths.slice(offset, offset + PACKAGE_BATCH) }));
            }
            return facts;
        },
        close() { return native?.close(); }
    };
}

module.exports = { darwinHelper };
