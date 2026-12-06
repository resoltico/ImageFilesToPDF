"use strict";
const { stdin, stdout, stderr, versions } = require("node:process");
const { VERSION } = require("../core/product.js");
const { conversation } = require("../finder-wire/session.js");
const { decodeMessage } = require("../finder-wire/protocol.js");
const { failedRun, runOutcome, RUN_OUTCOME, DOCUMENT_OUTCOME, ISSUE } = require("../core/outcomes.js");
const { commandSession } = require("../engine/processes.js");
const { convert } = require("../engine/convert.js");
const { ClientProtocolError, dialogue } = require("./dialogue.js");
const { utf8Lines, lineWriter } = require("./stdio.js");
const { message, issueMessage } = require("../core/messages.js");
const IDENTITY = globalThis.iftpWireIdentity ?? "source";
const { interactions } = require("./interactions.js");

function decodeClient(line) {
    try { return decodeMessage("client", line); }
    catch (error) { throw new ClientProtocolError(error); }
}

function receiveClient(queue, answer) {
    try { queue.receive(answer); }
    catch (error) { throw new ClientProtocolError(error); }
}

async function relayClient(queue, messages, inputFailed) {
    try {
        for await (const line of messages) {
            const answer = decodeClient(line);
            if (answer.type === "stop") { queue.stop(); }
            else { receiveClient(queue, answer); }
        }
        inputFailed(new Error(message("engineSessionFailed")));
    } catch (error) {
        inputFailed(error);
        if (error instanceof ClientProtocolError) { queue.abort(error); return; }
    }
    queue.stop();
}

function protocolReceipt(fault, receipt = { rejected: [], skipped: [], duplicates: [], documents: [], settings: null, diagnostics: [], issues: [] }) {
    const retain = ({ code }) => code !== ISSUE.canceled && code !== "protocol";
    const documents = receipt.documents.map((document) => ({
        ...document,
        state: document.state === DOCUMENT_OUTCOME.canceled ? DOCUMENT_OUTCOME.failed : document.state,
        issues: document.issues.filter(retain)
    }));
    return { ...receipt, state: RUN_OUTCOME.incomplete, documents, issues: [...receipt.issues.filter(retain), ...fault.issues] };
}

async function runConversion({ inputItems, toolPaths }, read, send, { convertRun, protocol }) {
    const commands = commandSession();
    const queue = dialogue(commands, protocol);
    let fault = null;
    let finishing = false;
    let receipt = null;
    const inputFailed = (error) => { if (!finishing) { fault ??= error; } };
    const incoming = relayClient(queue, read, inputFailed).catch(inputFailed);
    try {
        const session = interactions((event) => {
            protocol.accept(event);
            send(event).then((delivered) => {
                if (!delivered && !finishing) { queue.stop(); }
            });
        }, async (event) => {
            const reply = queue.expect(event);
            if (!await send(event)) { queue.stop(); }
            return reply;
        });
        receipt = await convertRun({ inputItems, order: "natural", recursive: true }, commands, { session, toolPaths });
        if (fault && !(fault instanceof ClientProtocolError)) {
            const issue = { ...issueMessage("protocol", "transport", "engineSessionFailed"), diagnostic: { message: fault.message } };
            receipt = { ...receipt, ...runOutcome(receipt.documents, receipt.rejected, [...receipt.issues, issue], receipt.diagnostics) };
        }
    } finally {
        finishing = true;
        protocol.accept({ type: "work-closed" });
        read.close();
        await incoming;
        try { await commands.close(); }
        catch (error) { receipt = failedRun(error, receipt); }
    }
    return { receipt: fault instanceof ClientProtocolError ? protocolReceipt(fault, receipt) : receipt,
        protocolFault: fault instanceof ClientProtocolError };
}

async function reportProtocolFault(protocol, send, error) {
    protocol.accept({ type: "protocol-refusal" });
    const outcome = { type: "outcome", receipt: protocolReceipt(error) };
    protocol.accept(outcome);
    await send(outcome);
    return 1;
}

async function exchange(send, read, errors, convertRun) {
    const { messages } = read;
    const protocol = conversation();
    try {
        const hello = { type: "hello", version: VERSION, runtime: versions.node, identity: IDENTITY };
        protocol.accept(hello);
        if (!await send(hello)) { return 1; }
        const first = await messages.next();
        if (first.done && !protocol.eof()) { throw new Error(message("engineSessionFailed")); }
        const request = decodeClient(first.value);
        if (request.type !== "start") { throw new ClientProtocolError(new Error(message("engineMessageOrder"))); }
        protocol.accept(request);
        // Continue from the same iterator so queued lines stay in order.
        const rest = { [Symbol.asyncIterator]: () => messages, close: () => read.close() };
        const { receipt, protocolFault } = await runConversion(request, rest, send, { convertRun, protocol });
        const outcome = { type: "outcome", receipt };
        protocol.accept(outcome);
        return await send(outcome) && !protocolFault ? 0 : 1;
    } catch (error) {
        if (error instanceof ClientProtocolError) { return reportProtocolFault(protocol, send, error); }
        errors.write(`${error.message}\n`);
        return 1;
    }
}

async function serve({ input = stdin, output = stdout, errors = stderr, convertRun = convert } = {}) {
    const read = utf8Lines(input);
    try { return await exchange(lineWriter(output), read, errors, convertRun); }
    finally { read.close(); }
}

module.exports = { serve };
