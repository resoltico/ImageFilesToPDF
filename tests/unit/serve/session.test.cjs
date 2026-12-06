"use strict";
const { besideSources, pageSettings } = require("../../../src/core/conversion-request.js");
const test = require("node:test");
const assert = require("node:assert/strict");
const { PassThrough } = require("node:stream");
const { Buffer } = require("node:buffer");
const { createInterface } = require("node:readline");
const { setImmediate } = require("node:timers/promises");
const { runOutcome, failedRun } = require("../../../src/core/outcomes.js");
const { previewContext } = require("../ports/preview-context.cjs");
const { UserCanceled } = require("../../../src/core/errors.js");
const { validateSettings, DEFAULT_SETTINGS } = require("../../../src/core/settings.js");
const { VERSION } = require("../../../src/core/product.js");
const loaded = {};
test.before(() => {
    Object.assign(loaded,
        require("../../../src/serve/serve.js"),
        require("../../../src/finder-wire/outcome.js"));
});

const refused = { path: "/fixture/vector.svg", name: "vector.svg", code: "unsupported-format", stage: "selection", reason: "Unsupported." };
const start = { type: "start", inputItems: ["/fixture/photo.png"], toolPaths: { vips: "/chosen/vips" } };
const settings = { type: "settings", values: pageSettings(DEFAULT_SETTINGS), destination: besideSources() };
const context = previewContext(1, ["/fixture/"]);
const plan = { settings: DEFAULT_SETTINGS, destination: { kind: "beside-sources", mode: "combined" }, documents: [
    { sources: start.inputItems, target: { kind: "automatic", path: "/fixture/photo.pdf", occupancy: "available" } }
] };
const saved = { state: "saved", sources: start.inputItems, pages: 1, target: { kind: "automatic", path: "/fixture/photo.pdf" }, embeddedSourceMetadata: 0, output: "/fixture/photo.pdf", issues: [] };

function connect(convertRun) {
    const errors = new PassThrough(), input = new PassThrough(), output = new PassThrough();
    const lines = createInterface({ input: output })[Symbol.asyncIterator]();
    const reader = loaded.engineEventReader();
    let diagnostic = "";
    errors.setEncoding("utf8");
    errors.on("data", (part) => { diagnostic += part; });
    const done = loaded.serve({ input, output, errors, convertRun }).finally(() => { output.end(); errors.end(); });
    return {
        send(event) { input.write(`${JSON.stringify(event)}\n`); },
        sendBytes: (value) => input.write(value),
        eof() { input.end(); },
        async next(type) {
            for (;;) {
                const { value, done: ended } = await lines.next();
                assert.equal(ended, false, diagnostic || `Session ended before ${type}.`);
                const event = reader.accept(value);
                if (event) {
                    assert.equal(event.type, type, JSON.stringify(event));
                    return event;
                }
            }
        },
        async close(expected = 0) {
            assert.equal(await done, expected, diagnostic);
            output.end();
            input.end();
            return diagnostic;
        }
    };
}

function savedOutcome(selection) {
    return { ...runOutcome([saved], selection.rejected), duplicates: selection.duplicates, skipped: selection.skipped, settings: DEFAULT_SETTINGS };
}

function conversion(selection, process) {
    return async (invocation, commands, { session, toolPaths }) => {
        assert.deepEqual(invocation.inputItems, start.inputItems);
        assert.deepEqual(toolPaths, { vips: "/chosen/vips" });
        try {
            if (selection.rejected.length > 0 && !await session.review(selection)) { throw new UserCanceled(); }
            const read = ({ values, destination }) => validateSettings({ ...values, mode: destination.mode });
            let chosen = read(await session.settings(selection));
            if (!chosen.settings) { chosen = read(await session.settings(selection, chosen.issues)); }
            assert.deepEqual(chosen.settings, DEFAULT_SETTINGS);
            if (!await session.preview(plan, [])) { throw new UserCanceled(); }
            session.acceptSettings(chosen.settings);
            await process?.(commands, session.sink);
            return savedOutcome(selection);
        } catch (error) { return failedRun(error); }
    };
}

test("one session reviews, repeats invalid settings and publishes its ordered outcome", { timeout: 3000 }, async () => {
    const pipe = connect(conversion({ ...context, rejected: [refused] }, (commands, progress) => {
        commands.checkpoint();
        progress.start(1);
        progress.report({ done: 1, images: 1, phase: "progressSaved" });
    }));
    assert.equal((await pipe.next("hello")).version, VERSION);
    pipe.send(start);
    assert.deepEqual((await pipe.next("review")).context.rejected, [refused]);
    pipe.send({ type: "continue" });
    await pipe.next("settings-needed");
    pipe.send({ type: "settings", values: {}, destination: besideSources() });
    assert.equal((await pipe.next("settings-invalid")).issues.length, 6);
    pipe.send(settings);
    const { previewId } = await pipe.next("preview");
    pipe.send({ type: "create", previewId });
    assert.deepEqual((await pipe.next("settings-accepted")).values, DEFAULT_SETTINGS);
    assert.deepEqual(await pipe.next("progress"), { type: "progress", done: 1, total: 1, images: 1, phase: "progressSaved" });
    assert.deepEqual((await pipe.next("outcome")).receipt, savedOutcome({ ...context, rejected: [refused] }));
    await pipe.close();
});

test("Stop and EOF during consent or settings reject the pending answer and finish canceled", { timeout: 3000 }, async () => {
    for (const scenario of ["review", "cancel-review", "settings", "invalid-settings", "EOF"]) {
        const review = scenario.includes("review");
        const pipe = connect(conversion({ ...context, rejected: review ? [refused] : [] }));
        await pipe.next("hello");
        pipe.send(start);
        await pipe.next(review ? "review" : "settings-needed");
        if (scenario === "invalid-settings") {
            pipe.send({ type: "settings", values: {}, destination: besideSources() });
            await pipe.next("settings-invalid");
        }
        if (scenario === "EOF") { pipe.eof(); }
        else { pipe.send({ type: scenario === "cancel-review" ? "cancel" : "stop" }); }
        const { receipt } = await pipe.next("outcome");
        assert.equal(receipt.state, "canceled");
        assert.equal(receipt.issues.some(({ stage }) => stage === "transport"), scenario === "EOF");
        await pipe.close();
    }
});

test("Stop during active work is latched until the next safe checkpoint", { timeout: 3000 }, async () => {
    const native = Promise.withResolvers();
    const pipe = connect(conversion(context, async (commands, progress) => {
        progress.report({ done: 0, images: 1, phase: "progressPreparing", detail: { index: 1, total: 1, name: "photo.png" } });
        await native.promise;
        commands.checkpoint();
    }));
    await pipe.next("hello");
    pipe.send(start);
    await pipe.next("settings-needed");
    pipe.send(settings);
    const { previewId } = await pipe.next("preview");
    pipe.send({ type: "create", previewId });
    await pipe.next("settings-accepted");
    await pipe.next("progress");
    pipe.send({ type: "stop" });
    await setImmediate();
    native.resolve();
    const { receipt } = await pipe.next("outcome");
    assert.equal(receipt.state, "canceled");
    assert.deepEqual(receipt.documents, []);
    await pipe.close();
});

test("a protocol refusal preserves completed PDFs and removes cancellation records", { timeout: 3000 }, async () => {
    const native = Promise.withResolvers();
    const canceled = { code: "canceled", stage: "preparation", params: {}, message: "Stopped." };
    const otherIssue = { code: "protocol", stage: "transport", params: {}, message: "Earlier transport issue." };
    const cleanup = { code: "cleanup", stage: "cleanup", params: {}, message: "An earlier cleanup failed." };
    const documents = [saved, { sources: ["/fixture/other.png"], target: { kind: "automatic", path: "/fixture/other.pdf" },
        state: "canceled", pages: 0, embeddedSourceMetadata: 0, issues: [canceled] }];
    const pipe = connect(async (request, commands, { session }) => {
        await session.settings(context);
        await session.preview(plan, []);
        session.acceptSettings(DEFAULT_SETTINGS);
        session.sink.report({ done: 0, images: 1, phase: "progressPreparing" });
        await native.promise;
        assert.throws(() => commands.checkpoint(), UserCanceled);
        return { ...runOutcome(documents, [], [canceled, otherIssue, cleanup]), destination: besideSources(), settings: DEFAULT_SETTINGS,
            duplicates: [], skipped: [] };
    });
    await pipe.next("hello");
    pipe.send(start);
    await pipe.next("settings-needed");
    pipe.send(settings);
    const { previewId } = await pipe.next("preview");
    pipe.send({ type: "create", previewId });
    await pipe.next("settings-accepted");
    await pipe.next("progress");
    pipe.send({ type: "continue" });
    await setImmediate();
    native.resolve();
    const { receipt } = await pipe.next("outcome");
    assert.equal(receipt.state, "incomplete");
    assert.deepEqual(receipt.issues.map(({ code }) => code), ["cleanup", "protocol"]);
    assert.deepEqual(receipt.documents.map(({ state, output, issues }) => [state, output, issues]), [
        ["saved", "/fixture/photo.pdf", []], ["failed", undefined, []]
    ]);
    await pipe.close(1);
});

test("invalid bytes and out-of-order messages fail visibly", { timeout: 3000 }, async () => {
    const bytes = connect(() => { throw new Error("Conversion must not start."); });
    await bytes.next("hello");
    bytes.sendBytes(Buffer.from([0xff, 0x0a]));
    assert.deepEqual((await bytes.next("outcome")).receipt.issues.map(({ code }) => code), ["protocol"]);
    assert.equal(await bytes.close(1), "");
    const partial = connect(() => assert.fail("Conversion must not start without a line ending."));
    await partial.next("hello");
    partial.sendBytes(JSON.stringify(start));
    partial.eof();
    assert.equal((await partial.next("outcome")).receipt.state, "incomplete");
    assert.equal(await partial.close(1), "");
    const early = connect(() => { throw new Error("Conversion must not start."); });
    await early.next("hello");
    early.send(settings);
    assert.deepEqual((await early.next("outcome")).receipt.issues.map(({ code }) => code), ["protocol"]);
    assert.equal(await early.close(1), "");
    const extra = connect(conversion(context));
    await extra.next("hello");
    extra.send(start);
    await extra.next("settings-needed");
    extra.send({ type: "continue" });
    const { receipt } = await extra.next("outcome");
    assert.equal(receipt.state, "incomplete");
    assert.deepEqual(receipt.issues.map(({ code }) => code), ["protocol"]);
    await extra.close(1);
});


test("EOF before Start fails visibly and Stop immediately after Start finishes without a document", { timeout: 3000 }, async () => {
    const unopened = connect(() => { throw new Error("Conversion must not start after EOF."); });
    await unopened.next("hello");
    unopened.eof();
    assert.match(await unopened.close(1), /did not complete/u);

    const early = connect(async (invocation, commands) => {
        assert.deepEqual(invocation.inputItems, start.inputItems);
        await setImmediate();
        try { commands.checkpoint(); }
        catch (error) { return failedRun(error); }
        throw new Error("The first safe checkpoint must observe Stop.");
    });
    await early.next("hello");
    early.send(start);
    early.send({ type: "stop" });
    assert.deepEqual((await early.next("outcome")).receipt.documents, []);
    await early.close();
});
