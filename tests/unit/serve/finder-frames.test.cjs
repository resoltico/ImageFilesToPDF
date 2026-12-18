"use strict";
const assert = require("node:assert/strict");
const test = require("node:test");
const { VERSION, MINIMUM_NODE_VERSION } = require("../../../src/core/product.js");
const { DEFAULT_SETTINGS } = require("../../../src/core/settings.js");
const { message } = require("../../../src/core/messages.js");
const { FRAME_BYTES, fitsFrame } = require("../../../src/finder-wire/frame-size.js");
const ports = {};
test.before(() => {
    Object.assign(ports,
        require("../../../src/core/run-report.js"),
        require("../../../src/serve/serve.js"),
        require("../ports/terminal-fixture.cjs"),
        require("../ports/finder-engine-fixture.cjs"));
});

const HELLO = { type: "hello", version: VERSION, runtime: MINIMUM_NODE_VERSION, identity: "paired" };
const DOCUMENTS = [
    { state: "saved", sources: ["/in/a.png", "/in/b.png"], target: { kind: "automatic", path: "/in/a.pdf" }, embeddedSourceMetadata: 0, output: "/in/a.pdf", pages: 2, issues: [] },
    { state: "recovered", sources: ["/in/c.png"], target: { kind: "automatic", path: "/in/c.pdf" }, embeddedSourceMetadata: 0, recovery: "/recovery/c.pdf", pages: 1, issues: [], diagnostics: [] }
];
const RECEIPT = { state: "incomplete", settings: DEFAULT_SETTINGS, rejected: [], issues: [], duplicates: [], skipped: [],
    documents: DOCUMENTS, diagnostics: [{ code: "small-note" }], elapsedMs: 42, reviewed: true };
const line = (event) => `${JSON.stringify(event)}\n`;

function foundEngine(chunks) {
    return ports.scriptedChild({ output: [line(HELLO)], answer: ({ type }) => type === "start" ? chunks : [] });
}

test("the serving engine and Finder preserve saved and recovered paths when diagnostics exceed the old result limit", async () => {
    const long = "x".repeat(7 * FRAME_BYTES);
    const diagnostic = { code: "large", text: long };
    const documents = [{ ...DOCUMENTS[0], issues: [{ code: "cleanup", stage: "cleanup", params: {}, message: "Owner cleanup failed.", diagnostic }] },
        DOCUMENTS[1]];
    const { status, written } = await ports.serverFrames(ports.serve, { ...RECEIPT, documents, diagnostics: [...Array(5).fill(diagnostic), ...RECEIPT.diagnostics] });
    assert.equal(status, 0);
    assert.ok(written.every((frame) => fitsFrame(frame.slice(0, -1))));
    const result = ports.paired(written, status)();
    const [saved, recovered] = result.documents;
    assert.deepEqual([saved.output, recovered.recovery, saved.sources], ["/in/a.pdf", "/recovery/c.pdf", ["/in/a.png", "/in/b.png"]]);
    assert.deepEqual(saved.issues, [{ code: "cleanup", stage: "cleanup", params: {}, message: "Owner cleanup failed." }]);
    assert.deepEqual(result.diagnostics.map(({ code }) => code), ["small-note", "finder-diagnostics-omitted"]);
});

test("interrupted serving reports only the saved and recovered paths received before the failure", async () => {
    for (const [cutoff, paths] of [[1, []], [2, ["/in/a.pdf"]], [3, ["/in/a.pdf", "/recovery/c.pdf"]]]) {
        const { status, written } = await ports.serverFrames(ports.serve, RECEIPT, cutoff);
        assert.equal(status, 1);
        assert.throws(ports.paired(written, status), (error) => {
            assert.equal(error.outcome.state, "incomplete");
            assert.deepEqual(error.outcome.documents.map(({ output, recovery }) => output ?? recovery), paths);
            assert.match(ports.reportText(error.outcome), /results could not be confirmed.*Other PDFs may exist/su);
            assert.doesNotMatch(ports.reportText(error.outcome), /No PDF was created/u);
            return true;
        });
    }
});

test("a complete outcome keeps all its report data despite a later teardown fault", async () => {
    const { status, written } = await ports.serverFrames(ports.serve, RECEIPT);
    assert.equal(status, 0);
    assert.deepEqual(ports.paired(written, status)(), RECEIPT);
    assert.throws(ports.paired([...written, "{not JSON\n"], 7), (error) => {
        assert.deepEqual(error.outcome, RECEIPT);
        return true;
    });
});

test("Finder preserves only locally verifiable locations after Create is acknowledged", async () => {
    const [saved, recovered] = DOCUMENTS;
    const foreign = { ...recovered, recovery: "C:/recovery/c.pdf" };
    const { status, written } = await ports.serverFrames(ports.serve, { ...RECEIPT, documents: [saved, foreign] });
    assert.equal(status, 0);
    for (const [removeAck, expected] of [[true, []], [false, [saved]]]) {
        const messages = removeAck ? written.filter((frame) => JSON.parse(frame).type !== "settings-accepted") : written;
        assert.throws(ports.paired(messages, 0), (error) => {
            assert.deepEqual(error.outcome.documents, expected);
            assert.ok(error.outcome.issues.some(({ code }) => code === "outcome-unconfirmed"));
            return true;
        });
    }
});

test("oversized, malformed and incomplete engine outputs cannot become confirmed receipts", () => {
    const direct = line({ type: "outcome", receipt: RECEIPT });
    for (const [chunks, errorId] of [
        [["x".repeat(FRAME_BYTES + 1)], "engineFrameTooLarge"],
        [[line({ chunk: "short", more: true })], "engineMessageOrder"],
        [[direct], "engineMessageOrder"]
    ]) {
        const engine = foundEngine(chunks);
        assert.throws(ports.session(engine, ports.hooks()).run, (error) => error.message === message(errorId) && error.outcome === undefined);
        assert.equal(engine.closedCount, 1);
    }
});

test("an oversized unfinished frame is refused before polling for any more bytes", () => {
    const engine = foundEngine(["x".repeat(FRAME_BYTES + 1), "\n"]);
    const { tick } = engine;
    const finished = [];
    engine.tick = () => {
        const bytes = tick();
        finished.push(bytes.length);
        return bytes;
    };
    assert.throws(ports.session(engine, ports.hooks()).run, (error) => error.message === message("engineFrameTooLarge"));
    assert.equal(finished.length, 2);
    assert.equal(finished.at(-1), FRAME_BYTES + 1);
});

test("the Finder refuses an oversized Start without sending any selection", () => {
    const engine = foundEngine([]);
    const items = [`/${"x".repeat(FRAME_BYTES)}.png`];
    assert.throws(ports.session(engine, ports.hooks(), { items }).run, (error) => error.message === message("engineFrameTooLarge"));
    assert.deepEqual(engine.sent, []);
    assert.equal(engine.closedCount, 1);
});

test("an exact budget Start counts the payload independently of its line ending", () => {
    const empty = { type: "start", inputItems: [""], toolPaths: {} };
    const length = FRAME_BYTES - JSON.stringify(empty).length;
    const items = [`/${"x".repeat(length - 1)}`];
    const receipt = { ...RECEIPT, state: "incomplete", settings: null, documents: [] };
    const engine = foundEngine([ports.engineLines({ type: "outcome", receipt })]);
    assert.deepEqual(ports.session(engine, ports.hooks(), { items }).run(), receipt);
    assert.equal(engine.sent[0].inputItems[0].length, length);
});
