"use strict";
const { recoverInterrupted } = require("./recovery.js");
const { dirname } = require("../core/paths.js");

const { message, issueMessage } = require("../core/messages.js");
const { OperationError, UserCanceled } = require("../core/errors.js");
const { inspectCandidates } = require("./source-inspection.js");
const { collectImageFiles } = require("./admission.js");
const { makeTimestamp } = require("../core/timestamps.js");
const { createJob, unitsOf, runJob } = require("./job.js");
const { selectionContext, selectionEvidence } = require("../core/selection-policy.js");
const { validateSettings } = require("../core/settings.js");
const { calculatePageGeometry, calculatePlacement } = require("../core/geometry.js");
const { AUTOMATIC_DESTINATION, destinationIssues, resolvedDestination, invalidRequest, pageSettings, modeFor } = require("../core/conversion-request.js");
const { ISSUE, RUN_OUTCOME, runOutcome, noImagesIssue, issuesOf } = require("../core/outcomes.js");
const { planDocuments, requirePlanParent } = require("./planner.js");

async function prepareSelection(options, capability) {
    options.progress.phase("progressCheckingTools");
    const conversion = await options.conversion(capability);
    const capabilities = await options.capabilities();
    const { tree, sources, publication, destinationNames } = capabilities;
    if (!tree || !sources || !publication || typeof destinationNames?.inspectParent !== "function" ||
        ["facts", "readable", "capture", "verifyCaptured", "prefix", "pngPictures", "pictures"].some((method) => typeof sources[method] !== "function")) {
        throw new OperationError(message("filesystemCapabilitiesUnavailable"));
    }
    return { ...capabilities, conversion };
}

async function select(invocation, { operations, progress }, { tree, sources, conversion }, run) {
    progress.phase("progressFindingImages");
    const items = [];
    for (const value of invocation.inputItems) { items.push(typeof value === "string" ? await operations.resolve(value) : value); }
    const selected = await collectImageFiles(operations, items, tree,
        { order: invocation.order, recursive: invocation.recursive, evidence: run.selection });
    return inspectCandidates(conversion, selected, { sources, progress, order: invocation.order });
}

function describePlan(settings, destination, planned, rasterBudgetLimitedPages) {
    return {
        settings, destination,
        ...(rasterBudgetLimitedPages > 0 ? { rasterBudgetLimitedPages } : {}),
        documents: planned.documents.map((document, index) => ({
            sources: document.sources.map((source) => source.path), target: planned.targets[index]
        }))
    };
}

async function observeClaimHints(planned, destinationNames) {
    if (!destinationNames.claimHint) { return; }
    const hints = new Map();
    for (const target of planned.targets) {
        const directory = dirname(target.path);
        if (!hints.has(directory)) { hints.set(directory, await destinationNames.claimHint(directory)); }
        Object.assign(target, { claimHint: hints.get(directory) });
    }
}

async function requestPlan(invocation, selection, ports, advisory) {
    const { settings, destination, previewParent } = invocation;
    const { timestamp } = destination;
    const planned = await planDocuments(settings, selection, { destination, timestamp: timestamp || makeTimestamp(ports.time), advisory, previewParent }, ports);
    let rasterBudgetLimitedPages = 0;
    for (const source of selection.images.filter((entry) => entry.admission?.image)) {
        const { image } = source.admission;
        try {
            const placement = calculatePlacement(calculatePageGeometry(settings, image), image, settings);
            if (placement.rasterBudgetLimited) { rasterBudgetLimitedPages += 1; }
        }
        catch (error) {
            if (!(error instanceof OperationError)) { throw error; }
            planned.issues.push(...error.issues.map((issue) => ({ ...issue, source: source.path })));
        }
    }
    if (advisory) { await observeClaimHints(planned, ports.destinationNames); }
    return { ...planned, description: advisory ? describePlan(settings, destination, planned, rasterBudgetLimitedPages) : null };
}

async function normalizeIntent(request, operations, draft = false) {
    const { settings, destination = AUTOMATIC_DESTINATION } = request;
    const target = await resolvedDestination(destination, operations.resolvePath, draft, operations.filenameLength);
    const issues = destinationIssues(target, operations.filenameLength);
    if (issues.length > 0) { throw invalidRequest(issues); }
    return { ...request, settings: { ...settings, mode: modeFor(target) }, destination: target };
}

async function previewDraft({ settings, destination }, selection, options, ports) {
    try {
        const request = await normalizeIntent({ settings, destination }, options.operations, true);
        const preview = options.interaction.preview ? await requestPlan(request, selection, ports, true) : null;
        return { request, preview };
    } catch (error) {
        const issues = issuesOf(error, "planning");
        if (issues.some((issue) => [ISSUE.canceled, ISSUE.fault].includes(issue.code))) { throw error; }
        return { issues };
    }
}

async function awaitUser(run, duration, request) {
    if (run.started === undefined) { return request(); }
    const waitingAt = duration();
    try { return await request(); }
    finally { run.waitedMs = (run.waitedMs ?? 0) + Math.max(0, duration() - waitingAt); }
}

async function confirmDraft(answer, selection, { options, ports, run }) {
    const { settings, issues } = validateSettings({ ...answer.values, mode: modeFor(answer.destination) });
    if (!settings) { return { issues }; }
    const draft = await previewDraft({ settings: pageSettings(settings), destination: answer.destination }, selection, options, ports);
    if (!draft.request) { return draft; }
    const { request, preview } = draft;
    if (preview) {
        const accepted = await awaitUser(run, options.duration,
            () => options.interaction.preview(preview.description, preview.issues));
        if (!accepted || preview.issues.length > 0) { return { revision: true }; }
        await requirePlanParent(ports.destinationNames, request.destination, preview.exactParent);
    }
    options.interaction.acceptSettings(settings);
    return { request: { ...request, previewParent: preview?.exactParent } };
}

async function interactiveRequest(selection, options, ports, run) {
    const { progress, interaction } = options;
    progress.pause();
    const context = { ...selectionContext(selection), diagnostics: progress.diagnostics };
    if (selection.rejected.length > 0) {
        if (!await awaitUser(run, options.duration, () => interaction.review(context))) { throw new UserCanceled(); }
        Object.assign(run, { reviewed: true });
    }
    Object.assign(run, { stage: "settings-interaction" });
    let result = {};
    do {
        const { issues, revision } = result;
        const answer = await awaitUser(run, options.duration,
            () => interaction.settings(context, issues, revision));
        result = await confirmDraft(answer, selection, { options, ports, run });
    } while (!result.request);
    return result.request;
}

async function executePlan(request, environment, options, { run, planned }) {
    const { destination, settings } = request;
    const { operations, progress } = options;
    run.stage = "setup";
    const storage = environment.storage ?? await options.openStorage();
    const recoveryJob = { ...environment, operations, storage, progress };
    progress.diagnostics.push(...await options.reclaim(storage, (directory, journal, marker) => recoverInterrupted(recoveryJob, directory, journal, marker)));
    Object.assign(run, { stage: "execution", settings, destination });
    const sources = planned.documents.reduce((sum, document) => sum + document.sources.length, 0);
    progress.expect({ units: unitsOf(settings, sources), images: sources });
    const job = await createJob(operations, settings, { ...environment, progress, storage }, planned.documents);
    Object.assign(run, { timed: true });
    await runJob(job, run);
}

function recordInputConsent(selection, invocation, interactive, run) {
    if (interactive || selection.rejected.length === 0) { return; }
    if (invocation.allowPartial) { run.reviewed = true; }
    else { run.issues.push(issueMessage("input-refused", "selection", selection.images.length > 0 ? "strictInputRefusal" : "strictInputRefusalNoneAdmitted")); }
}

async function processRequest(invocation, options, run) {
    const { interaction, operations } = options;
    const interactive = interaction.kind === "interactive";
    const unattended = interactive ? null : await normalizeIntent(invocation, operations);
    const inputItems = await (options.prepareInputItems?.(invocation.inputItems) ?? invocation.inputItems);
    const advisory = invocation.operation === "plan";
    const environment = await prepareSelection(options, advisory ? "inspection" : "conversion");
    run.stage = "selection";
    const selection = await select({ ...invocation, inputItems }, options, environment, run);
    if (selection.images.length === 0) {
        run.issues.push(noImagesIssue());
        if (!advisory) { return; }
    }
    const ports = { destinationNames: environment.destinationNames, outputName: operations.outputName, time: options.planningTime ?? options.now() };
    const request = interactive ? await interactiveRequest(selection, options, ports, run) : unattended;
    Object.assign(run, { stage: "planning" });
    recordInputConsent(selection, invocation, interactive, run);
    const planned = await requestPlan(request, selection, ports, advisory);
    run.issues.push(...planned.issues);
    if (advisory) {
        run.plan = planned.description;
        return;
    }
    if (run.issues.length > 0) { return; }

    await executePlan(request, environment, options, { run, planned });
}

async function finish(run, { duration, progress, close }) {
    try { if (run.timed && run.started !== undefined) { run.elapsedMs = Math.max(0, Math.round(duration() - run.started - (run.waitedMs ?? 0))); } }
    catch (error) { run.issues.push(...issuesOf(error, "execution")); }
    try { progress.close(); }
    catch (error) { run.issues.push(...issuesOf(error, "cleanup")); }
    try { await close(); }
    catch (error) { run.issues.push(...issuesOf(error, "cleanup")); }
}

async function execute(invocation, options) {
    const run = { stage: "setup", documents: [], selection: selectionEvidence(), settings: null, issues: [] };
    try {
        if (invocation.operation !== "plan") { run.started = options.duration?.(); }
        await processRequest(invocation, options, run);
    }
    catch (error) { run.issues.push(...issuesOf(error, run.stage)); }
    finally { await finish(run, options); }
    const outcome = runOutcome(run.documents, run.selection.rejected, run.issues, options.progress.diagnostics);
    if (run.plan && run.issues.length === 0 && run.selection.rejected.length === 0) { outcome.state = RUN_OUTCOME.complete; }
    return {
        ...outcome, ...run.selection, settings: run.settings,
        ...(run.destination ? { destination: run.destination } : {}),
        ...(run.plan ? { plan: run.plan } : {}),
        ...(run.reviewed ? { reviewed: true } : {}),
        ...(run.elapsedMs === undefined ? {} : { elapsedMs: run.elapsedMs })
    };
}

module.exports = { execute };
