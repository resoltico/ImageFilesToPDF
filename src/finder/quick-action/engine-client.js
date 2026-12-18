"use strict";
const { besideSources, pageSettings } = require("../../core/conversion-request.js");
const { VERSION } = require("../../core/product.js");
const { supportsNode, runtimeUnavailableIssue } = require("../../core/runtime.js");
const { OperationError, errorMessage, isUserCanceled } = require("../../core/errors.js");
const { message, issueMessage } = require("../../core/messages.js");
const { runOutcome, ISSUE, DOCUMENT_OUTPUT, isClientProtocolRefusal } = require("../../core/outcomes.js");
const { conversation } = require("../../finder-wire/session.js");
const { encodeMessage, requireHello, PROTOCOL_FAILURE_STATUS } = require("../../finder-wire/protocol.js");
const { fitsFrame } = require("../../finder-wire/frame-size.js");
const { frameError } = require("../../finder-wire/frames.js");
const { engineEventReader } = require("../../finder-wire/outcome.js");
const { ChildStartError, startChild } = require("./engine-child.js");
const { materializeEngine, reportFileCleanup } = require("./engine-file.js");
const { finderDirectories } = require("./executable-search.js");
const { absoluteMacPath, TOOL_NAMES } = require("../../core/executable-search.js");
const { chosenExecutableIssue } = require("../../core/setup.js");
const MAX_VERSION_UNITS = 256;

function versionChild(executable, launch) {
    try { return launch(executable, ["--version"]); }
    catch (error) {
        if (error instanceof ChildStartError && (error.phase !== "refused" || error.diagnostic.cleanup.length > 0)) { throw error; }
        if (error instanceof OperationError) { return null; }
        throw error;
    }
}

function observedVersion(child) {
    child.finishInput();
    let output = "";
    while (!child.closed()) {
        output += child.tick();
        if (output.length > MAX_VERSION_UNITS) { throw frameError(); }
    }
    return output.trim().replace(/^v/u, "");
}

function findNode(directories, chosen, launch) {
    ObjC.import("Foundation");
    const manager = $.NSFileManager.defaultManager;
    const paths = chosen === undefined ? directories.map((directory) => `${directory}/node`) : [chosen];
    const found = [];
    for (const executable of paths.filter((path) => absoluteMacPath(path) && manager.isExecutableFileAtPath(path))) {
        const candidate = { path: executable };
        found.push(candidate);
        const child = versionChild(executable, launch);
        if (child) {
            try {
                const version = observedVersion(child);
                if (/^\d+\.\d+\.\d+(?:-[\w.-]+)?$/u.test(version)) { candidate.version = version; }
                if (child.result().status === 0 && supportsNode(version)) { return executable; }
            } finally { child.close(); }
        }
    }
    const issue = runtimeUnavailableIssue(found);
    const issues = chosen === undefined ? [issue] : [chosenExecutableIssue("node", chosen), issue];
    throw new OperationError(issue.message, { issues });
}

function wire(child, pulse) {
    let buffered = "";
    let stopSent = false;
    let earlierInputFailure = false;
    const reader = engineEventReader();
    function nextLine() {
        let newline = buffered.indexOf("\n");
        while (newline === -1 && !child.closed()) {
            if (!fitsFrame(buffered)) { throw frameError(); }
            // Consume complete frames already available before sending Stop.
            pulse();
            buffered += child.tick();
            newline = buffered.indexOf("\n");
        }
        if (newline === -1) {
            if (!fitsFrame(buffered)) { throw frameError(); }
            if (buffered.length > 0 || reader.incomplete) { throw frameError("engineMessageIncomplete"); }
            return null;
        }
        const line = buffered.slice(0, newline);
        buffered = buffered.slice(newline + 1);
        return line;
    }
    return {
        partialOutcome: reader.partial,
        inputFailed: () => earlierInputFailure || (child.inputBroken() && !stopSent),
        send(event) {
            const line = encodeMessage("client", event);
            if (!fitsFrame(line.slice(0, -1))) { throw frameError(); }
            earlierInputFailure ||= child.inputBroken();
            stopSent ||= event.type === "stop";
            child.send(line);
        },
        receive() {
            for (let line = nextLine(); line !== null; line = nextLine()) {
                const reporting = reader.ending;
                const event = reader.accept(line);
                if (!reporting && reader.ending) { return { type: "work-closed" }; }
                if (event !== null) { return event; }
            }
            return null;
        }
    };
}

function reply(hooks, event, context) {
    try {
        if (event.type === "review") { hooks.review(event.context); return { type: "continue" }; }
        if (event.type === "preview") {
            const decision = hooks.preview?.(event.plan, event.issues, context, event.diagnostics);
            if (decision !== true && decision !== false) { return { type: "stop" }; }
            return { type: decision === true ? "create" : "revise", previewId: event.previewId };
        }
        const values = hooks.settings(event.context, event.issues);
        const destination = hooks.destination?.(values) ?? besideSources(values.mode);
        return { type: "settings", values: pageSettings(values), destination };
    } catch (error) {
        if (!isUserCanceled(error)) { throw error; }
        return { type: event.type === "review" ? "cancel" : "stop" };
    }
}

function routeEvent(event, hooks, { session, messages, observed }) {
    try { session.accept(event); }
    catch (cause) { throw new OperationError(message("engineMessageOrder"), { cause }); }
    if (event.type === "work-closed") { return; }
    observed.context = event.context ?? observed.context;
    if (event.type === "settings-accepted") { observed.createAccepted = observed.createRequested === true; }
    if (event.type === "progress") { hooks.progress(event); return; }
    if (session.stopping) { return; }
    if (event.type === "settings-accepted") { hooks.acceptSettings(event.values); return; }
    const response = reply(hooks, event, observed.context);
    session.accept(response);
    if (response.type === "create") { observed.createRequested = true; }
    messages.send(response);
}

function sessionFailure(child, cause, outcome) {
    const diagnostic = { message: cause === undefined ? message("engineSessionFailed") : errorMessage(cause) };
    const field = cause === undefined ? "message" : "process";
    try {
        const { status, diagnostic: processDiagnostic } = child.result();
        Object.assign(diagnostic, { status, ...(processDiagnostic ? { [field]: processDiagnostic } : {}) });
    } catch (error) { diagnostic.statusObservation = errorMessage(error); }
    return new OperationError(message("engineSessionFailed"), { diagnostic, outcome, cause });
}

function settle(run) {
    try { return { receipt: run() }; }
    catch (error) { return { error }; }
}

function closeSession(child, settled, engineFile) {
    try { child.close(); engineFile.close(); }
    catch (error) {
        const outcome = settled.receipt ?? settled.error?.outcome;
        const failure = sessionFailure(child, error, outcome);
        if (Object.hasOwn(settled, "error")) { failure.diagnostic.earlier = errorMessage(settled.error); }
        throw failure;
    }
}

function finishOutcome(child, messages, event) {
    try {
        child.finishInput();
        // The outcome reader already closed the work phase. No further engine event belongs to this receipt.
        if (messages.receive()) { throw frameError("engineMessageOrder"); }
        const expected = isClientProtocolRefusal(event.receipt) ? PROTOCOL_FAILURE_STATUS : 0;
        if (messages.inputFailed() || child.result().status !== expected) { throw new Error(message("engineSessionFailed")); }
    } catch (error) {
        throw sessionFailure(child, error, event.receipt);
    }
    return event.receipt;
}

function observedReceipt(context) {
    if (!context) { return undefined; }
    const { duplicates, skipped, rejected, diagnostics } = context;
    return { ...runOutcome([], rejected, [], diagnostics), duplicates, skipped, settings: null };
}

function localDocument({ state, output, recovery }) {
    return !Object.hasOwn(DOCUMENT_OUTPUT, state) || absoluteMacPath(output ?? recovery);
}

function interruptedOutcome(partial, observed) {
    const result = partial ?? observedReceipt(observed.context);
    if (!partial && !observed.createRequested) { return result; }
    const issue = issueMessage(ISSUE.unconfirmedOutcome, "reporting", "engineOutcomeInterrupted");
    const documents = observed.createAccepted ? result.documents.filter(localDocument) : [];
    return { ...result, documents, issues: [...result.issues, issue] };
}

function requireConfirmedReceipt(child, receipt, observed) {
    const invalid = receipt.documents.some((document) => !localDocument(document) ||
        (!observed.createAccepted && Object.hasOwn(DOCUMENT_OUTPUT, document.state)));
    if (invalid) {
        const partial = interruptedOutcome({ ...receipt, state: "incomplete" }, observed);
        throw sessionFailure(child, frameError("engineMessageOrder"), partial);
    }
}

function complete(child, messages, request, { hooks, session, identity, engineFile }) {
    const hello = messages.receive();
    if (!hello) { throw sessionFailure(child); }
    requireHello(hello, VERSION, identity);
    engineFile.checkIdentity();
    session.accept(hello);
    session.accept(request);
    messages.send(request);
    const observed = {};
    try {
        let event = messages.receive();
        while (event && event.type !== "outcome") {
            routeEvent(event, hooks, { session, messages, observed });
            event = messages.receive();
        }
        if (!event) { throw sessionFailure(child, undefined, interruptedOutcome(messages.partialOutcome(), observed)); }
        requireConfirmedReceipt(child, event.receipt, observed);
        return finishOutcome(child, messages, event);
    } catch (error) {
        if (error?.outcome) { throw error; }
        const outcome = interruptedOutcome(messages.partialOutcome(), observed);
        if (!outcome) { throw error; }
        throw sessionFailure(child, error, outcome);
    }
}

function launchEngineFile(executable, engineFile, launch) {
    try { engineFile.verify(); }
    catch (error) {
        reportFileCleanup(error, engineFile.close);
        throw error;
    }
    try { return launch(executable, [engineFile.path, "--serve"]); }
    catch (error) {
        if (error instanceof ChildStartError && error.diagnostic.settlement === "not-started") { reportFileCleanup(error, engineFile.close); }
        throw error;
    }
}

// launch and materialize are the native child and engine file; tests pass stand-ins.
function engineSession(bundle, items, hooks, { directories = finderDirectories(), chosen = {}, temporaryDirectory, launch = startChild, materialize = materializeEngine } = {}) {
    const executable = findNode(directories, chosen.node, launch);
    const toolPaths = Object.fromEntries(TOOL_NAMES.filter((name) => Object.hasOwn(chosen, name)).map((name) => [name, chosen[name]]));
    const request = { type: "start", inputItems: items, toolPaths };
    const engineFile = materialize(bundle, temporaryDirectory);
    const child = launchEngineFile(executable, engineFile, launch);
    const session = conversation();
    const messages = wire(child, () => {
        if (session.canStop && hooks.stopped()) {
            session.accept({ type: "stop" });
            try {
                messages.send({ type: "stop" });
                if (child.inputBroken()) { child.finishInput(); }
            }
            catch { child.finishInput(); }
        }
    });
    const settled = settle(() => complete(child, messages, request, { hooks, session, identity: bundle.identity, engineFile }));
    closeSession(child, settled, engineFile);
    if (Object.hasOwn(settled, "error")) { throw settled.error; }
    return settled.receipt;
}

module.exports = { engineSession };
