"use strict";
const { message, issueMessage } = require("../core/messages.js");
const fs = require("node:fs");
const { open } = require("node:fs/promises");
const { pdfWriter } = require("./pdf-writer.js");
const { readStagedPdf } = require("./pdf-reader.js");
const { rasterEvidence } = require("./pdf-raster.js");
const { availableParallelism } = require("node:os");
const { platform } = require("node:process");
const { performance } = require("node:perf_hooks");
const { darwinHelper } = require("./platform/darwin.js");
const { execute } = require("../application/workflow.js");
const { createProgress } = require("../application/progress.js");
const { IssueError, OperationError } = require("../core/errors.js");
const { issuesOf, ISSUE } = require("../core/outcomes.js");
const { WINDOWS, resolvedSource, outputName, filenameLength, toolPath, resolvedPath } = require("./paths.js");
const { localFilesystem } = require("./filesystem.js");
const { destinationOperations } = require("./publication.js");
const { workspaceStore } = require("./workspaces.js");
const { commandOutput } = require("./processes.js");
const { conversionOperations } = require("../backend/conversion.js");
const { checkTools } = require("./tools.js");

const MAX_PREPARATION_WORKERS = 4;
const PRIVATE_FILE_MODE = 0o600;

async function closePdf(handle, error) {
    try { await handle?.close(); }
    catch (cause) {
        const issue = issueMessage(ISSUE.writer, "writing", "pdfCloseUnconfirmed");
        const issues = [...(error ? issuesOf(error, "writing") : []), { ...issue, diagnostic: { message: cause.message } }];
        throw Object.assign(new IssueError(issue.message, { cause, issues }), { settlement: "uncertain" });
    }
    return { error };
}

async function writePdf(storage, { path, geometry, expected }, checkpoint, produce) {
    const pages = [];
    const { error } = await storage.writePdf(path, async () => {
        let handle = null;
        try {
            checkpoint();
            handle = await open(path, "wx", PRIVATE_FILE_MODE);
            const writer = pdfWriter(handle, geometry, expected, checkpoint);
            await writer.start();
            await produce({
                async append(page) {
                    const evidence = await rasterEvidence(page, checkpoint);
                    await writer.append(page);
                    pages.push(evidence);
                }
            });
            await writer.finish();
        } catch (failure) {
            // Throw only after close, so a failed write with known settlement can be discarded.
            return await closePdf(handle, failure);
        }
        return await closePdf(handle);
    });
    if (error) { throw error; }
    return { geometry, pages };
}

function pdfOperations(workspace, checkpoint, collectPageFacts) {
    return {
        writePdf: (path, geometry, expected, produce) => writePdf(workspace(), { path, geometry, expected }, checkpoint, produce),
        readPdf: (path, observed, expectation, verifiedPages) => readStagedPdf(path, observed, expectation,
            { checkpoint, verifiedPages: collectPageFacts ? verifiedPages : undefined })
    };
}

function configure(commands, verifiedPathText, collectPageFacts) {
    const windows = WINDOWS ? commands.windows : null;
    const mac = platform === "darwin" ? darwinHelper() : null;
    const files = localFilesystem(windows, mac, commands.checkpoint);
    let storage = null;
    const writer = (run) => storage.command([], run);
    const destination = destinationOperations(files,
        mac && { request: (request) => request.type === "renameExclusive" ? writer(() => mac.request(request)) : mac.request(request) },
        windows && { move: (from, to) => writer(() => windows.move(from, to)), addFileProblem: windows.addFileProblem });

    const staging = destination.operations;
    async function openStaging(area) {
        const volume = await staging.stagingVolume(area);
        Object.assign(area, { volume });
        commands.checkpoint();
        storage.rememberStaging(area);
        const opened = staging.openStaging(area);
        if (opened) { storage.rememberStaging(area); }
        else { storage.forgetStaging(area); }
        return opened;
    }
    function closeStaging(area) {
        const issues = staging.closeStaging(area);
        if (issues.length === 0) { storage.forgetStaging(area); }
        return issues;
    }

    async function recoverStaging(area) {
        const issues = await staging.recoverStaging(area);
        if (issues.length === 0) { storage.forgetStaging(area); }
        return issues;
    }

    return {
        close: () => mac?.close(),
        capabilities: () => ({ ...files, ...destination }),
        async openStorage() {
            storage = await workspaceStore(files, commands, windows);
            return storage;
        },
        operations: {
            platform,
            ...staging, openStaging, closeStaging, recoverStaging,
            fits: commands.fits,
            toolPath,
            checkpoint: commands.checkpoint,
            ...pdfOperations(() => storage, commands.checkpoint, collectPageFacts),
            preparationConcurrency: Math.max(1, Math.min(MAX_PREPARATION_WORKERS, availableParallelism() - 1)),
            async run(argv, label, { readOnly = false, env, timeoutMs }) {
                commands.checkpoint();
                const request = (args) => commands.request(args, { env, timeoutMs });
                const result = await (readOnly ? request(argv) : storage.command(argv, request));
                return commandOutput(result, argv, label, readOnly);
            },
            resolve: (value) => resolvedSource(value, verifiedPathText),
            resolvePath: (value, kind) => resolvedPath(value, verifiedPathText, kind),
            outputName,
            filenameLength,
            fileKind: async (file) => (await files.tree.inspect(file)).kind,
            verifyFile(file, label) {
                if (destination.publication.facts(file).size <= 0) {
                    throw new OperationError(message("fileEmptyOrInvalid", { label, path: file }));
                }
            },
            removeFile(file) {
                try {
                    if (!storage.canReleaseFiles(file)) { throw new OperationError(message("workspaceWriterMayBeActive")); }
                    fs.rmSync(file, { force: true });
                    return { state: "removed" };
                }
                catch (error) {
                    const [issue] = issuesOf(error, "cleanup");
                    return { state: "failed", issue: { ...issue, code: ISSUE.cleanup, diagnostic: { path: file, message: error.message } } };
                }
            },
            createWorkspace: () => storage.create(),
            removeWorkspace: (directory) => storage.removeWorkspace(directory)
        }
    };
}

async function convert(invocation, commands, { session, toolPaths, sink, expandInputItems } = {}) {
    const ports = configure(commands, Boolean(session) || invocation.verifiedPathText === true, !session);
    const progress = createProgress([session?.sink ?? sink].filter(Boolean), commands.stopped);
    const interaction = session ? { kind: "interactive", review: session.review, settings: session.settings, acceptSettings: session.acceptSettings, preview: session.preview } : { kind: "unattended" };
    const observations = new Map();
    const outcome = await execute(invocation, {
        ...ports, progress, interaction, planningTime: new Date(),
        prepareInputItems(inputItems) {
            commands.windows?.checkSetup();
            return expandInputItems ? expandInputItems(inputItems) : inputItems;
        },
        conversion: async (capability) => conversionOperations(ports.operations, await checkTools(commands, toolPaths, capability,
            (observation) => observations.set(observation.name, observation))),
        reclaim: (storage, recover) => storage.reclaim(recover),
        duration: () => performance.now()
    });
    return session ? outcome : { ...outcome,
        toolObservations: ["vips", "vipsheader"].flatMap((name) => observations.has(name) ? [observations.get(name)] : []) };
}
module.exports = { convert };
