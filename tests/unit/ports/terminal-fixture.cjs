"use strict";

const { besideSources, pageSettings } = require("../../../src/core/conversion-request.js");
const { PassThrough, Writable } = require("node:stream");
const { DEFAULT_SETTINGS } = require("../../../src/core/settings.js");
const { previewContext } = require("./preview-context.cjs");
const { PREVIEW, scriptedChild, hooks, session } = require("./finder-engine-fixture.cjs");

const line = (event) => `${JSON.stringify(event)}\n`;

async function serverFrames(serve, receipt, cutoff = Infinity) {
    const written = [];
    const input = new PassThrough();
    let packets = 0;
    const output = new Writable({
        write(bytes, encoding, done) {
            const frame = bytes.toString("utf8");
            const event = JSON.parse(frame);
            if (event.type.startsWith("outcome-")) {
                if (packets === cutoff) { done(new Error("Fixture peer stopped reading.")); return; }
                packets += 1;
            }
            written.push(frame);
            if (event.type === "settings-needed") { input.write(line({ type: "settings", values: pageSettings(DEFAULT_SETTINGS), destination: besideSources() })); }
            if (event.type === "preview") { input.write(line({ type: "create", previewId: event.previewId })); }
            done();
        }
    });
    input.write(line({ type: "start", inputItems: ["/fixture.png"], toolPaths: {} }));
    async function convertRun(invocation, commands, { session: interaction }) {
        await interaction.settings(previewContext(1));
        await interaction.preview(PREVIEW.plan, []);
        interaction.acceptSettings(DEFAULT_SETTINGS);
        return receipt;
    }
    const status = await serve({ input, output, errors: new PassThrough(), convertRun });
    output.end();
    input.end();
    return { status, written };
}

function paired(written, status) {
    const [opening, ...frames] = written;
    const engine = scriptedChild({ output: [opening], status, maxPolls: frames.length + 10,
        answer: (event) => event.type === "start" ? frames : [] });
    return session(engine, hooks(), { identity: JSON.parse(opening).identity }).run;
}

module.exports = { serverFrames, paired };
