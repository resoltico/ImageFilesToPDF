"use strict";
const { VERSION } = require("../../core/product.js");
const { supportsNode, runtimeUnavailableIssue } = require("../../core/runtime.js");
const { OperationError, errorMessage, isUserCanceled } = require("../../core/errors.js");
const { message } = require("../../core/messages.js");
const { runOutcome } = require("../../core/outcomes.js");
const { conversation } = require("../../core/session.js");
const { encodeMessage, decodeMessage, requireHello } = require("../../core/protocol.js");
const { startChild } = require("./engine-child.js");
const { materializeEngine } = require("./engine-cache.js");
const { finderDirectories } = require("./executable-search.js");
const { absoluteMacPath, TOOL_NAMES } = require("../../core/executable-search.js");
const { chosenExecutableIssue } = require("../../core/setup.js");

function versionChild(executable, launch) {
    try { return launch(executable, ["--version"]); }
    catch (error) {
        if (error instanceof OperationError) { return null; }
        throw error;
    }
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
                child.finishInput();
                let output = "";
                while (!child.closed()) { output += child.tick(); }
                const version = output.trim().replace(/^v/u, "");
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
    return {
        send(event) { child.send(encodeMessage("client", event)); },
        receive() {
            let newline = buffered.indexOf("\n");
            while (newline === -1 && !child.closed()) {
                // Drain complete frames before sending Stop. A terminal frame
                // returned by this tick wins over a Stop latched during it.
                pulse();
                buffered += child.tick();
                newline = buffered.indexOf("\n");
            }
            if (newline === -1) {
                if (buffered.length > 0 && !child.inputBroken() && child.result().status === 0) { throw new OperationError(message("engineMessageIncomplete")); }
                return null;
            }
            const event = decodeMessage("engine", buffered.slice(0, newline));
            buffered = buffered.slice(newline + 1);
            return event;
        }
    };
}

function reply(hooks, event, context) {
    try {
        if (event.type === "review") { hooks.review(event.context); return { type: "continue" }; }
        if (event.type === "preview") {
            const decision = hooks.preview?.(event.plan, event.issues, context, event.diagnostics);
            if (decision === true) { return { type: "create" }; }
            return { type: decision === false ? "change-destination" : "stop" };
        }
        const values = hooks.settings(event.context, event.issues);
        const destination = hooks.destination?.(values);
        return { type: "settings", values, ...(destination ? { destination } : {}) };
    } catch (error) {
        if (!isUserCanceled(error)) { throw error; }
        return { type: event.type === "review" ? "cancel" : "stop" };
    }
}

function routeEvent(event, hooks, { session, messages, observed }) {
    try { session.accept(event.type); }
    catch (cause) { throw new OperationError(message("engineMessageOrder"), { cause }); }
    observed.context = event.context ?? observed.context;
    if (event.type === "progress") { hooks.progress(event); return; }
    if (session.stopping) { return; }
    if (event.type === "settings-accepted") { hooks.acceptSettings(event.values); return; }
    const response = reply(hooks, event, observed.context);
    session.accept(response.type);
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

function closeSession(child, settled) {
    try { child.close(); }
    catch (error) {
        const outcome = settled.receipt ?? settled.error?.outcome;
        const failure = sessionFailure(child, error, outcome);
        if (Object.hasOwn(settled, "error")) { failure.diagnostic.earlier = errorMessage(settled.error); }
        throw failure;
    }
}

function finishOutcome(child, messages, session, event) {
    session.accept("outcome");
    try {
        child.finishInput();
        const extra = messages.receive();
        if (extra) { session.accept(extra.type); }
        if (child.inputBroken() || child.result().status !== 0) { throw new Error(message("engineSessionFailed")); }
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

function complete(child, messages, request, { hooks, session, identity }) {
    const hello = messages.receive();
    if (!hello) { throw sessionFailure(child); }
    requireHello(hello, VERSION, identity);
    session.accept("hello");
    session.accept("start");
    messages.send(request);
    const observed = {};
    try {
        let event = messages.receive();
        while (event && event.type !== "outcome") {
            routeEvent(event, hooks, { session, messages, observed });
            event = messages.receive();
        }
        if (!event) { throw sessionFailure(child, undefined, observedReceipt(observed.context)); }
        return finishOutcome(child, messages, session, event);
    } catch (error) {
        if (!observed.context || error?.outcome) { throw error; }
        throw sessionFailure(child, error, observedReceipt(observed.context));
    }
}

// launch and materialize are the native child and engine file; tests pass stand-ins.
function engineSession(bundle, items, hooks, { directories = finderDirectories(), chosen = {}, home, launch = startChild, materialize = materializeEngine } = {}) {
    const executable = findNode(directories, chosen.node, launch);
    const toolPaths = Object.fromEntries(TOOL_NAMES.filter((name) => Object.hasOwn(chosen, name)).map((name) => [name, chosen[name]]));
    const request = { type: "start", inputItems: items, toolPaths };
    const file = materialize(bundle, home ?? String(ObjC.unwrap($.NSHomeDirectory())));
    const child = launch(executable, [file, "--serve"]);
    const session = conversation();
    const messages = wire(child, () => {
        if (session.canStop && hooks.stopped()) {
            session.accept("stop");
            messages.send({ type: "stop" });
        }
    });
    const settled = settle(() => complete(child, messages, request, { hooks, session, identity: bundle.identity }));
    closeSession(child, settled);
    if (Object.hasOwn(settled, "error")) { throw settled.error; }
    return settled.receipt;
}

module.exports = { engineSession };
