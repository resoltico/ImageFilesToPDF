"use strict";

const { Buffer } = require("node:buffer");
const { posix } = require("node:path");
const { OperationError, UserCanceled } = require("../../../src/core/errors.js");
const { message } = require("../../../src/core/messages.js");
const { outputNameForSeparate } = require("../../../src/core/naming.js");
const { issuesOf } = require("../../../src/core/outcomes.js");
const { headerField } = require("./fake-vipsheader.cjs");

const WORKSPACE = "/work/ImageFilesToPDF";
const PORT_BUDGET = 122880;
const commandBytes = (argv) => argv.reduce((total, argument) => total + Buffer.byteLength(argument) + 1, 0);

function fixtureFiles(options) {
    let identity = 0;
    const files = new Map();
    const put = (path, properties = {}) => {
        const bytes = options.emptyFiles?.includes(path) ? 0 : 1024;
        identity += 1;
        files.set(path, { identity: String(identity), size: bytes, ...properties });
    };
    for (const file of options.files ?? []) { put(file); }
    return { files, put };
}

function pdfOutput({ files }, argv) {
    const file = files.get(argv.at(-1));
    if (!file) { throw new Error("The PDF is absent."); }
    return argv[1] === "info" ? `Page count: ${file.pages ?? 0}` : "";
}

function toolOutput(fixture, put, argv) {
    const [tool, operation] = argv;
    if (tool.endsWith("/vipsheader")) {
        if (operation === "-f") {
            const fields = [];
            let index = 1;
            while (argv[index] === "-f") {
                fields.push(argv[index + 1]);
                index += 2;
            }
            return argv.slice(index).flatMap(() => fields.map((field) => headerField(fixture, field))).join("\n");
        }
        const paths = argv.slice(2);
        const text = headerField(fixture, operation);
        return paths.length === 1 ? text : paths.map((path) =>
            `${path}: ${fixture.width ?? 600}x${fixture.height ?? 400} uchar, 3 bands, srgb, ${fixture.loader ?? "pngload"}\n${text.split("\n").filter(Boolean).map((line) => `${path}: ${line}`).join("\n")}`).join("\n");
    }
    if (tool.endsWith("/pdfcpu")) { return pdfOutput(fixture, argv); }
    if (operation === "avg") { return "0"; }
    if (!fixture.files.has(argv[2])) { throw new Error(`The raster input is absent: ${argv[2]}`); }
    put(argv[3].replace(/\[.*$/u, ""));
    return "";
}

function destinationStaging({ files, directories, occupied, fault, copy, events }) {
    return {
        stagingArea(path) {
            const directory = posix.join(posix.dirname(path), ".ImageFilesToPDF-test");
            return { directory, file: `${directory}/ready.pdf` };
        },
        openStaging({ directory }) {
            fault("openStaging", [directory]);
            if (occupied(directory)) {
                throw new OperationError("The command failed while making a place for the PDF in the output folder.", {
                    diagnostic: { message: "File exists" }
                });
            }
            directories.add(directory);
            return true;
        },
        closeStaging({ directory, file }) {
            try { fault("closeStaging", [directory]); }
            catch (error) { return issuesOf(error, "cleanup"); }
            files.delete(file);
            directories.delete(directory);
            return [];
        },
        copyBeside(from, to, checkpoint) {
            events.push(["copyBeside", from, to]);
            try { checkpoint?.(); fault("copyBeside", [from, to]); copy(from, to); const observed = files.get(to); return { ...observed, entryIdentity: observed.identity }; }
            catch (error) {
                if (error instanceof UserCanceled) { throw error; }
                throw new OperationError("The PDF could not be copied.", { diagnostic: { message: error.message } });
            }
        }
    };
}

function workspaceStorage(files, put) {
    return {
        rememberClaim: () => undefined, rememberPublished: () => undefined, rememberStaging: () => undefined, rememberDiscarded: () => undefined,
        hasPendingStaging: () => false,
        downloads: () => "/Downloads/",
        entries(directory) {
            const prefix = `${directory}/`;
            return [...new Set([...files.keys()].filter((path) => path.startsWith(prefix)).map((path) => path.slice(prefix.length).split("/")[0]))];
        },
        write: (path, value) => put(path, { value }),
        remove: (path) => files.delete(path)
    };
}

function pdfFixtureWriter(files, put, events, fault) {
    return async (path, geometry, expected, produce) => {
        let pages = 0;
        await produce({ append(page) {
            fault("appendPage", [path, page]);
            if (!files.has(page.path)) { throw new Error("The prepared page is absent."); }
            pages += 1;
            events.push(["appendPage", page.path, path]);
        } });
        put(path, { pages });
    };
}

const PREFIXES = Object.freeze({
    jpegload: "ffd8ff", uhdrload: "ffd8ff", pngload: "89504e470d0a1a0a",
    "pngload_buffer": "89504e470d0a1a0a", tiffload: "49492a00", heifload: "000000186674797068656963",
    webpload: "524946460000000057454250"
});

function fixturePrefix(fixture) {
    return fixture.prefix ?? Buffer.from(PREFIXES[fixture.loader ?? "pngload"] ?? PREFIXES.jpegload, "hex");
}

function pictureFixture(fixture, facts) {
    return { kind: "still", count: 1, ...(facts.format === "JPEG" ? { frame: { width: fixture.width, height: fixture.height, channels: fixture.bands ?? 3 } } : {}) };
}

function createConversionFixture(options = {}) {
    const { files, put } = fixtureFiles(options);
    const directories = new Set(options.directories);
    const occupied = (path) => files.has(path) || directories.has(path) || (options.danglingLinks ?? []).includes(path);
    const facts = (path) => files.get(path) ?? { identity: "", size: -1 };
    const fixture = { files, commands: [], events: [], bands: options.bands ?? 3 };
    function copy(from, to) {
        if (!files.has(from)) { throw new Error("The source is absent."); }
        put(to, { size: facts(from).size });
    }
    function fault(name, args) {
        const result = options.faults?.[name];
        const value = typeof result === "function" ? result(...args) : result;
        if (value instanceof Error) { throw value; }
        return value;
    }
    function remove(name, path, discard) {
        fixture.events.push([name, path]);
        try {
            fault(name, [path]);
            discard();
            return { state: "removed" };
        } catch (error) {
            const [issue] = issuesOf(error, "cleanup");
            return { state: "failed", issue: { ...issue, code: error instanceof UserCanceled ? "canceled" : "cleanup", diagnostic: { path, message: error.message } } };
        }
    }
    const operations = {
        toolPath: (path) => path,
        checkpoint: () => undefined,
        preparationConcurrency: 1,
        writePdf: pdfFixtureWriter(files, put, fixture.events, fault),
        fits: (argv) => commandBytes(argv) <= PORT_BUDGET,
        run(argv, label) {
            fixture.commands.push(argv);
            try { return fault("run", [argv, label]) ?? toolOutput(fixture, put, argv); }
            catch (error) {
                if (error instanceof TypeError || error instanceof UserCanceled || error instanceof OperationError) { throw error; }
                throw new OperationError(message("nativeCommandFailedForOperation", { label }), {
                    command: JSON.stringify(argv), diagnostic: { message: error.message }
                });
            }
        },
        resolve: (path) => ({ path }),
        fileKind(path) {
            if (directories.has(path)) { return "directory"; }
            return files.has(path) ? "file" : "unavailable";
        },
        outputName: outputNameForSeparate,
        verifyFile(path, label) {
            if (facts(path).size <= 0) { throw new OperationError(message("fileEmptyOrInvalid", { label, path })); }
        },
        removeFile: (path) => remove("removeFile", path, () => files.delete(path)),
        createWorkspace: () => WORKSPACE,
        removeWorkspace: (path) => remove("removeWorkspace", path, () => {
            for (const file of files.keys()) { if (file.startsWith(`${path}/`)) { files.delete(file); } }
        }),
        ...destinationStaging({ files, directories, occupied, fault, copy, events: fixture.events })
    };
    function link(from, to) {
        if (occupied(to)) { return { state: "exists" }; }
        if (!files.has(from)) { throw new Error("The source is absent."); }
        files.set(to, files.get(from));
        return { state: "created" };
    }
    const publication = { facts, comparePublishedCopies: () => true, recoveryFacts: (path) => files.get(path) ?? null, actualPath: (path) => path, link, rename(from, to) {
            const result = link(from, to);
            if (result.state === "created") { files.delete(from); }
            return result;
        }
    };
    const sources = {
        facts: (path) => ({ identity: path, version: "1", size: String(facts(path).size) }),
        readable: (path) => files.has(path),
        capture(from, path) { copy(from, path); return { path, identity: from, version: "1", prefix: fixturePrefix(fixture) }; },
        verifyCaptured: () => undefined,
        prefix: () => fixturePrefix(fixture), pictures: (unused, image) => pictureFixture(fixture, image), pngPictures: () => ({ kind: fixture.pages > 1 ? "multiple" : "still", count: fixture.pages ?? 1 })
    };
    return Object.assign(fixture, { operations, storage: workspaceStorage(files, put), publication, sources, destinationNames: { inspectParent: () => "directory", directoryIdentity: () => "directory", occupant: (path) => occupied(path) ? { directory: directories.has(path) } : null } });
}
module.exports = { createConversionFixture };
