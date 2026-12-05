"use strict";
const { stdin, stdout, stderr, versions } = require("node:process");
const { VERSION } = require("../core/product.js");
const { conversation } = require("../finder-wire/session.js");
const { decodeMessage } = require("../finder-wire/protocol.js");
const { failedRun, runOutcome } = require("../core/outcomes.js");
const { commandSession } = require("../engine/processes.js");
const { convert } = require("../engine/convert.js");
const { dialogue } = require("./dialogue.js");
const { utf8Lines, lineWriter } = require("./stdio.js");
const { message, issueMessage } = require("../core/messages.js");
const IDENTITY = globalThis.iftpWireIdentity ?? "source";
const { interactions } = require("./interactions.js");

async function relayClient(queue, messages, inputFailed) {
    try {
        for await (const line of messages) {
            const answer = decodeMessage("client", line);
            if (answer.type === "stop") { queue.stop(); }
            else { queue.receive(answer); }
        }
        inputFailed(new Error(message("engineSessionFailed")));
    } finally { queue.stop(); }
}

async function runConversion({ inputItems, toolPaths }, read, send, { convertRun, protocol }) {
    const commands = commandSession();
    const queue = dialogue(commands, protocol);
    let fault = null;
    let finishing = false;
    let receipt = null;
    const inputFailed = (error) => { if (!finishing) { fault = error; } };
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
        if (fault) {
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
    return receipt;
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
        const request = decodeMessage("client", first.value);
        if (request.type !== "start") { throw new Error(message("engineMessageOrder")); }
        protocol.accept(request);
        // Continue from the same iterator so queued lines stay in order.
        const rest = { [Symbol.asyncIterator]: () => messages, close: () => read.close() };
        const receipt = await runConversion(request, rest, send, { convertRun, protocol });
        const outcome = { type: "outcome", receipt };
        protocol.accept(outcome);
        return await send(outcome) ? 0 : 1;
    } catch (error) {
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
