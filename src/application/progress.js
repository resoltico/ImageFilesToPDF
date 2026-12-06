"use strict";

const { isUserCanceled, UserCanceled } = require("../core/errors.js");

/*
 * Saying what the run is doing while it does it: the counting, the wording,
 * and where a stop takes effect. What shows any of it is surfaces.js.
 *
 * Two numbers are reported side by side and they are not the same number.
 * `done` is work that has finished; the label counts images, because "2 of 1"
 * in front of somebody waiting is nonsense whatever it is drawn beside.
 *
 * Two rules hold the rest of it up. The loop that owns an image opens and
 * closes its unit, and nothing else counts. And a report of what is about to
 * happen may stop the run, while a report of what has happened may not.
 */

function broadcast(sinks, state) {
    const failed = new Set();
    return (use, teardown = false) => {
        for (const sink of sinks) {
            if (teardown || !failed.has(sink)) {
                try {
                    use(sink);
                } catch (error) {
                    // Record the fault without unwinding from a publication.
                    if (isUserCanceled(error)) { state.stopped = true; }
                    else {
                        failed.add(sink);
                        state.diagnostics.push({ code: "observer-fault", message: String(error), stack: error?.stack ?? "" });
                    }
                }
            }
        }
    };
}

/*
 * Saying what is about to happen is where a stop takes effect, and there is no
 * list of such places to keep right: they are wherever the code says what it
 * is about to do. Nothing has been done yet at any of them, so nothing is
 * lost by not doing it, and a stage added later becomes a checkpoint by
 * writing the line that makes it visible.
 *
 * A sink can register Stop while processing a report. Check after notifying
 * it so that the same safe checkpoint observes that request.
 */
function announce(state, say, requiredStop) {
    say();
    state.stopped ||= Boolean(requiredStop?.());

    if (state.stopped) {
        throw new UserCanceled();
    }
}

function reporting(state, say, requiredStop) {
    const headline = (text, detail = undefined) => {
        state.phase = text;
        state.detail = detail;
        announce(state, say, requiredStop);
    };

    return {
        checking(done, images, description = "progressCheckingImages") {
            state.done = done;
            headline(description, { done, total: images });
        },
        beginning(index, originalName) {
            // A name is a line of the description, so it is kept to one.
            const name = String(originalName).replace(/\s+/gu, " ");

            headline("progressPreparing", { index, total: state.images, name });
        },

        capturing(done) { headline("progressCapturing", { done, total: state.images }); },

        phase: headline,

        preparedPage() { state.done += 1; },

        // What has happened, and the one report that may not stop the run:
        // unwinding past finished work throws away the account of it.
        finished(text) {
            state.done += 1;
            state.phase = text;
            state.detail = undefined;
            say();
        }
    };
}

function lifecycle(state, each) {
    return {
        /*
         * The second half of this object's life. It is alive before the images
         * have been counted, because finding them is itself worth saying, and
         * it has no total until they have been.
         */
        expect({ units, images }) {
            state.images = images;
            state.done = 0;
            each((sink) => sink.start(units));
        },

        pause() {
            each((sink) => sink.pause());
        },

        close() {
            if (state.closed) {
                return;
            }

            state.closed = true;
            each((sink) => sink.close(), true);
        }
    };
}

/*
 * Sinks observe progress; failed optional observers are detached.
 * Required Stop polling runs outside that broadcast at safe announcements.
 * Command-line progress can therefore stop without a visible surface.
 */
// requiredStop is optional: a run without a Stop control is never asked to stop.
function createProgress(sinks, requiredStop) {
    const state =
        // Every report sets its description and detail before it is made.
        { images: 0, done: 0, stopped: false, closed: false, diagnostics: [] };
    const each = broadcast(sinks, state);
    const say = () => each(
        (sink) => sink.report({ done: state.done, images: state.images, phase: state.phase,
            ...(state.detail ? { detail: state.detail } : {}) })
    );

    return { ...reporting(state, say, requiredStop), ...lifecycle(state, each), diagnostics: state.diagnostics, requestStop() { state.stopped = true; } };
}

module.exports = { createProgress };
