"use strict";
const { stdin, stdout, stderr, versions } = require("node:process");
const { VERSION } = require("../core/product.js");
const { conversation } = require("../core/session.js");
const { decodeMessage } = require("../core/protocol.js");
const { failedRun, runOutcome } = require("../core/outcomes.js");
const { commandSession } = require("../engine/processes.js");
const { convert } = require("../engine/convert.js");
const { dialogue } = require("./dialogue.js");
const { utf8Lines, lineWriter } = require("./stdio.js");
const { message, issueMessage } = require("../core/messages.js");
const IDENTITY = globalThis.iftpWireIdentity ?? "source";
const { interactions } = require("./interactions.js");

async function relayClient(queue, messages, protocol) {
    try {
        for await (const line of messages) {
            const answer = decodeMessage("client", line);
            if (answer.type === "stop") { queue.stop(); }
            else { queue.receive(answer); }
        }
        if (!protocol.eof()) { throw new Error(message("engineSessionFailed")); }
    } finally { queue.stop(); }
}

async function runConversion({ inputItems, toolPaths }, read, send, { convertRun, protocol }) {
    const commands = commandSession();
    const queue = dialogue(commands, protocol);
    let fault = null;
    let finishing = false;
    let receipt = null;
    const incoming = relayClient(queue, read, protocol).catch((error) => { if (!finishing) { fault = error; } });
    try {
        const session = interactions((event) => {
            protocol.accept(event.type);
            send(event).then((delivered) => {
                if (!delivered && !finishing) { queue.stop(); }
            });
        }, async (event) => {
            const reply = queue.expect(event.type);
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
        read.close();
        await incoming;
        try { commands.close(); }
        catch (error) { receipt = failedRun(error, receipt); }
    }
    return receipt;
}

async function exchange(send, read, errors, convertRun) {
    const { messages } = read;
    const protocol = conversation();
    try {
        protocol.accept("hello");
        if (!await send({ type: "hello", version: VERSION, runtime: versions.node, identity: IDENTITY })) { return 1; }
        const first = await messages.next();
        if (first.done && !protocol.eof()) { throw new Error(message("engineSessionFailed")); }
        const request = decodeMessage("client", first.value);
        if (request.type !== "start") { throw new Error(message("engineMessageOrder")); }
        protocol.accept(request.type);
        // Continue from the same iterator so queued lines stay in order.
        const rest = { [Symbol.asyncIterator]: () => messages, close: () => read.close() };
        const receipt = await runConversion(request, rest, send, { convertRun, protocol });
        protocol.accept("outcome");
        return await send({ type: "outcome", receipt }) ? 0 : 1;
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
