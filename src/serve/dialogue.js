"use strict";

const { OperationError, UserCanceled } = require("../core/errors.js");

const { ISSUE } = require("../core/outcomes.js");
const { issueMessage } = require("../core/messages.js");

class ClientProtocolError extends OperationError {
    constructor(cause) {
        const issue = issueMessage(ISSUE.protocol, "transport", "clientProtocolRefused");
        super(issue.message, { cause, issues: [{ ...issue, diagnostic: { message: cause.message } }] });
    }
}

function dialogue(commands, session) {
    let pending = null;
    return {
        expect(event) {
            commands.checkpoint();
            session.accept(event);
            const waiter = Promise.withResolvers();
            waiter.promise.catch(() => undefined);
            pending = waiter;
            return waiter.promise;
        },
        receive(answer) {
            session.accept(answer);
            const { resolve } = pending;
            pending = null;
            resolve(answer);
        },
        stop() {
            if (session.workClosed) { return; }
            session.accept({ type: "stop" });
            commands.requestStop();
            pending?.reject(new UserCanceled());
            pending = null;
        },
        abort(failure) {
            if (session.workClosed) { return; }
            session.accept({ type: "protocol-refusal" });
            commands.requestStop();
            pending?.reject(failure);
            pending = null;
        }
    };
}

module.exports = { ClientProtocolError, dialogue };
