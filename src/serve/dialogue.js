"use strict";

const { UserCanceled } = require("../core/errors.js");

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
        }
    };
}

module.exports = { dialogue };
