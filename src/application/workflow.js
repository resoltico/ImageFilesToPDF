"use strict";
const { message } = require("../core/messages.js");
const { OperationError, UserCanceled } = require("../core/errors.js");
const { inspectCandidates } = require("./source-inspection.js");
const { collectImageFiles } = require("./admission.js");
const { makeTimestamp } = require("../core/timestamps.js");
const { createJob, unitsOf, runJob } = require("./job.js");
const { selectionContext } = require("../core/selection-policy.js");
const { validateSettings } = require("../core/settings.js");
const { runOutcome, noImagesIssue, issuesOf } = require("../core/outcomes.js");

async function acceptedSettings(interaction, context) {
    let result = validateSettings(await interaction.settings(context));
    while (!result.settings) {
        result = validateSettings(await interaction.settings(context, result.issues));
    }
    interaction.acceptSettings(result.settings);
    return result.settings;
}

async function prepare(options) {
    options.progress.phase("progressCheckingTools");
    const conversion = await options.conversion();
    const capabilities = await options.capabilities();
    const { tree, sources, publication, storage, destinationNames } = capabilities;
    if (!tree || !sources || !publication || !storage || typeof destinationNames?.groups !== "function" ||
        ["facts", "readable", "capture", "prefix", "pngCount"].some((method) => typeof sources[method] !== "function")) {
        throw new OperationError(message("filesystemCapabilitiesUnavailable"));
    }
    options.progress.diagnostics.push(...await options.reclaim(storage));
    return { ...capabilities, conversion };
}

async function select(invocation, { operations, progress }, { tree, sources, conversion }, run) {
    progress.phase("progressFindingImages");
    const selected = await collectImageFiles(operations, invocation.inputItems.map(operations.resolve), tree);
    run.rejected = selected.rejected;
    return inspectCandidates(conversion, selected, { sources, progress });
}

async function convert(invocation, options, run) {
    const { interaction, operations, now, progress } = options;
    const environment = await prepare(options);
    Object.assign(run, { stage: "selection" });
    const selection = await select(invocation, options, environment, run);
    const { images, rejected } = selection;
    Object.assign(run, { rejected });
    if (images.length === 0) { run.issues.push(noImagesIssue()); return; }

    progress.pause();
    const context = { ...selectionContext(selection), diagnostics: progress.diagnostics };
    if (interaction.kind === "interactive" && rejected.length > 0) {
        if (!await interaction.review(context)) { throw new UserCanceled(); }
        Object.assign(run, { reviewed: true });
    }
    Object.assign(run, { stage: "settings-interaction" });
    const settings = interaction.kind === "interactive" ? await acceptedSettings(interaction, context) : invocation.settings;
    Object.assign(run, { stage: "execution" });
    progress.expect({ units: unitsOf(settings, images.length), images: images.length });
    const timestamp = invocation.timestamp || makeTimestamp(now());
    const job = await createJob(operations, settings, timestamp, { ...environment, progress });
    Object.assign(run, { started: now() });
    await runJob(job, images, run);
}

async function finish(run, { now, progress, close }) {
    try { if (run.started !== undefined) { run.elapsedMs = Math.max(0, now() - run.started); } }
    catch (error) { run.issues.push(...issuesOf(error, "execution")); }
    try { progress.close(); }
    catch (error) { run.issues.push(...issuesOf(error, "cleanup")); }
    try { await close(); }
    catch (error) { run.issues.push(...issuesOf(error, "cleanup")); }
}

async function execute(invocation, options) {
    const run = { stage: "setup", documents: [], rejected: [], issues: [] };
    try { await convert(invocation, options, run); }
    catch (error) { run.issues.push(...issuesOf(error, run.stage)); }
    finally { await finish(run, options); }
    return {
        ...runOutcome(run.documents, run.rejected, run.issues, options.progress.diagnostics),
        ...(run.reviewed ? { reviewed: true } : {}),
        ...(run.elapsedMs === undefined ? {} : { elapsedMs: run.elapsedMs })
    };
}

module.exports = { execute };
