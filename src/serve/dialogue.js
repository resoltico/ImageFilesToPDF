"use strict";

const { UserCanceled } = require("../core/errors.js");

function dialogue(commands, session) {
    let pending = null;
    return {
        expect(type) {
            commands.checkpoint();
            session.accept(type);
            const waiter = Promise.withResolvers();
            waiter.promise.catch(() => undefined);
            pending = waiter;
            return waiter.promise;
        },
        receive(answer) {
            session.accept(answer.type);
            const { resolve } = pending;
            pending = null;
            resolve(answer);
        },
        stop() {
            session.accept("stop");
            commands.requestStop();
            pending?.reject(new UserCanceled());
            pending = null;
        }
    };
}

module.exports = { dialogue };
