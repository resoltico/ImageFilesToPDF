"use strict";

const { message, issueMessage } = require("../core/messages.js");
const { OperationError, UserCanceled } = require("../core/errors.js");
const { inspectCandidates } = require("./source-inspection.js");
const { collectImageFiles, uniqueImages } = require("./admission.js");
const { makeTimestamp } = require("../core/timestamps.js");
const { createJob, unitsOf, runJob } = require("./job.js");
const { selectionContext } = require("../core/selection-policy.js");
const { validateSettings } = require("../core/settings.js");
const { AUTOMATIC_DESTINATION, destinationIssues, resolvedDestination, invalidRequest } = require("../core/conversion-request.js");
const { ISSUE, RUN_OUTCOME, runOutcome, noImagesIssue, issuesOf } = require("../core/outcomes.js");
const { planDocuments } = require("./planner.js");

async function prepare(options, advisory) {
    options.progress.phase("progressCheckingTools");
    const conversion = await options.conversion();
    const capabilities = await options.capabilities();
    const { tree, sources, publication, destinationNames } = capabilities;
    if (!tree || !sources || !publication || typeof destinationNames?.groups !== "function" ||
        ["facts", "readable", "capture", "prefix", "pngCount"].some((method) => typeof sources[method] !== "function")) {
        throw new OperationError(message("filesystemCapabilitiesUnavailable"));
    }
    if (!advisory) {
        const storage = capabilities.storage ?? await options.openStorage();
        options.progress.diagnostics.push(...await options.reclaim(storage));
        return { ...capabilities, conversion, storage };
    }
    return { ...capabilities, conversion };
}

async function select(invocation, { operations, progress }, { tree, sources, conversion }, run) {
    progress.phase("progressFindingImages");
    const selected = await collectImageFiles(operations, invocation.inputItems.map(operations.resolve), tree,
        { order: invocation.order, recursive: invocation.recursive });
    run.rejected = selected.rejected;
    return uniqueImages(await inspectCandidates(conversion, selected, { sources, progress }), invocation.order);
}

function describePlan(settings, destination, selection, planned) {
    return {
        settings, destination, provisionalNames: planned.provisionalNames,
        documents: planned.documents.map((document) => ({
            sources: document.sources.map((source) => source.path), intended: document.destination
        })),
        duplicates: selection.duplicates,
        skipped: selection.skipped,
        rejected: selection.rejected
    };
}

function requestPlan(invocation, selection, ports, advisory) {
    const { settings, destination, timestamp } = invocation;
    const planned = planDocuments(settings, selection, { destination, timestamp: timestamp || makeTimestamp(ports.time), advisory }, ports);
    return { ...planned, description: describePlan(settings, destination, selection, planned) };
}

function normalizeIntent(request, operations) {
    const { settings, destination = AUTOMATIC_DESTINATION, timestamp } = request;
    const target = resolvedDestination(destination, operations.resolvePath);
    const issues = destinationIssues(settings, target, timestamp || undefined);
    if (issues.length > 0) { throw invalidRequest(issues); }
    return { ...request, destination: target };
}

function previewDraft({ settings, destination }, selection, options, ports) {
    try {
        const request = normalizeIntent({ settings, destination }, options.operations);
        const preview = options.interaction.preview ? requestPlan(request, selection, ports, true) : null;
        return { request, preview };
    } catch (error) {
        const issues = issuesOf(error, "planning");
        if (issues.some((issue) => [ISSUE.canceled, ISSUE.fault].includes(issue.code))) { throw error; }
        return { issues };
    }
}

async function confirmDraft(answer, selection, options, ports) {
    const { settings, issues } = validateSettings(answer.values ?? answer);
    if (!settings) { return { issues }; }
    const draft = previewDraft({ settings, destination: answer.destination }, selection, options, ports);
    if (!draft.request) { return draft; }
    const { request, preview } = draft;
    if (preview) {
        const accepted = await options.interaction.preview(preview.description, preview.issues);
        if (!accepted || preview.issues.length > 0) { return { issues: preview.issues }; }
    }
    options.interaction.acceptSettings(settings);
    return { request };
}

async function interactiveRequest(selection, options, ports, run) {
    const { progress, interaction } = options;
    progress.pause();
    const context = { ...selectionContext(selection), diagnostics: progress.diagnostics };
    if (selection.rejected.length > 0) {
        if (!await interaction.review(context)) { throw new UserCanceled(); }
        run.reviewed = true;
    }
    run.stage = "settings-interaction";
    let result = {};
    do {
        const answer = await interaction.settings(context, result.issues);
        result = await confirmDraft(answer, selection, options, ports);
    } while (!result.request);
    return result.request;
}

async function executePlan(settings, environment, options, { run, planned }) {
    const { operations, now, progress } = options;
    Object.assign(run, { stage: "execution" });
    const sources = planned.documents.reduce((sum, document) => sum + document.sources.length, 0);
    progress.expect({ units: unitsOf(settings, sources), images: sources });
    const started = now();
    const job = await createJob(operations, settings, { ...environment, progress }, planned.documents);
    Object.assign(run, { started });
    await runJob(job, run);
}

async function processRequest(invocation, options, run) {
    const { interaction, operations } = options;
    const interactive = interaction.kind === "interactive";
    const unattended = interactive ? null : normalizeIntent(invocation, operations);
    const advisory = invocation.operation === "plan";
    const environment = await prepare(options, advisory);
    run.stage = "selection";
    const selection = await select(invocation, options, environment, run);
    Object.assign(run, { rejected: selection.rejected });
    if (selection.images.length === 0) {
        run.issues.push(noImagesIssue());
        if (!advisory) { return; }
    }
    const ports = { destinationNames: environment.destinationNames, outputName: operations.outputName, time: options.planningTime ?? options.now() };
    const request = interactive ? await interactiveRequest(selection, options, ports, run) : unattended;
    Object.assign(run, { stage: "planning" });
    const strict = !interactive && !invocation.allowPartial && selection.rejected.length > 0;
    if (strict) { run.issues.push(issueMessage("input-refused", "selection", "strictInputRefusal")); }
    const planned = requestPlan(request, selection, ports, advisory || strict);
    run.issues.push(...planned.issues);
    if (advisory) { run.plan = planned.description; }
    if (advisory || run.issues.length > 0) { return; }

    await executePlan(request.settings, environment, options, { run, planned });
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
    try { await processRequest(invocation, options, run); }
    catch (error) { run.issues.push(...issuesOf(error, run.stage)); }
    finally { await finish(run, options); }
    const outcome = runOutcome(run.documents, run.rejected, run.issues, options.progress.diagnostics);
    if (run.plan && run.issues.length === 0 && run.rejected.length === 0) { outcome.state = RUN_OUTCOME.complete; }
    return {
        ...outcome,
        ...(run.plan ? { plan: run.plan } : {}),
        ...(run.reviewed ? { reviewed: true } : {}),
        ...(run.elapsedMs === undefined ? {} : { elapsedMs: run.elapsedMs })
    };
}

module.exports = { execute };
