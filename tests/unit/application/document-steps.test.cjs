"use strict";

/*
 * The document executor's failure and cleanup steps, each driven directly.
 */

const assert = require("node:assert/strict");
const test = require("node:test");
const { executeDocuments } = require("../../../src/application/documents.js");
const { OperationError, UserCanceled } = require("../../../src/core/errors.js");
const { fixture } = require("./fixture-documents.cjs");
const { inspectModule } = require("../ports/inspect-module.cjs");

const { closePreparations, prepareGroup, prepareDocument, resolveValidationFailure, discardDisposable, handleDocumentFailure } =
    inspectModule(require.resolve("../../../src/application/documents.js"),
        ["closePreparations", "prepareGroup", "prepareDocument", "resolveValidationFailure", "discardDisposable", "handleDocumentFailure"]);

test("validation receives the semantic expectation produced when the writer closes", async () => {
    const sample = fixture();
    const { write } = sample.ports;
    const expectation = { pages: [{ width: 64, height: 48 }] };
    sample.ports.write = async (...args) => {
        await write(...args);
        return expectation;
    };
    sample.ports.validate = (staged, pages, observed) => {
        assert.equal(staged, "/work/0.pdf");
        assert.equal(pages, 1);
        assert.equal(observed, expectation);
        return { pageFacts: expectation.pages };
    };
    const [record] = await executeDocuments(sample.ports, sample.plans);
    assert.equal(record.state, "saved");
    assert.deepEqual(record.pageFacts, expectation.pages);
});

test("closing preparations reports failures as cleanup and skips slots never made", () => {
    assert.deepEqual(closePreparations([undefined]), []);
    const [issue] = closePreparations([{ close() { throw new Error("busy"); } }]);
    assert.deepEqual([issue.code, issue.stage, issue.message], ["cleanup", "cleanup", "busy"]);
});

test("a capture that throws before making a slot leaves nothing to close", async () => {
    const record = { pages: 0, issues: [] };
    const ports = { capturing: () => undefined, capture() { throw new Error("unreadable"); } };
    await assert.rejects(() => prepareGroup(ports, { record }, {}, [[0, { path: "/a.png" }]]), /unreadable/u);
    assert.deepEqual(record.issues, []);
});

test("sources are captured in groups of the parallelism, and no empty group follows", async () => {
    let groups = 0;
    const ports = { parallelism: 2, capturing() { groups += 1; }, capture: () => ({ ready: Promise.resolve({}), close: () => undefined }),
        inspect: (captures) => captures, verify: (slot, report) => report, beginning: () => undefined, prepare: () => Promise.resolve({}), remove: () => undefined, prepared: () => undefined };
    await prepareDocument(ports, { sources: [{ path: "/a" }, { path: "/b" }] }, { record: { pages: 0, issues: [] } }, { append: () => Promise.resolve() });
    assert.equal(groups, 1);
});

test("Stop during full decode waits for every started verification before releasing captures", async () => {
    const entered = Promise.withResolvers();
    const remaining = Promise.withResolvers();
    const closed = [];
    const record = { pages: 0, issues: [] };
    const group = [[0, { path: "/first.jpg" }], [1, { path: "/second.jpg" }]];
    const ports = {
        capturing: () => undefined,
        capture(source, index) { return { ready: Promise.resolve(index), close: () => closed.push(source.path) }; },
        inspect: (captures) => captures,
        verify(slot, { capture }) {
            if (capture === 0) { throw new UserCanceled(); }
            entered.resolve();
            return remaining.promise;
        },
        prepare: () => assert.fail("Stop prevents handoff")
    };
    const preparing = prepareGroup(ports, { record }, {}, group);
    await entered.promise;
    try { assert.deepEqual(closed, []); }
    finally { remaining.resolve({}); }
    await assert.rejects(preparing, UserCanceled);
    assert.deepEqual(closed, ["/first.jpg", "/second.jpg"]);
    assert.equal(record.pages, 0);
});

test("an unconfirmed validation is recorded at the validation stage", () => {
    const record = { issues: [{ code: "fault" }] };
    resolveValidationFailure({ artifact: { state: "validating", path: "/w/a.pdf" }, record });
    assert.deepEqual([record.issues[1].code, record.issues[1].stage], ["fault", "validation"]);
});

test("a prepared page that cannot be removed is a fatal cleanup issue", () => {
    const record = { issues: [] };
    discardDisposable({ remove() { throw new Error("stuck"); } }, { record, artifact: null, page: "/prepared.png" });
    assert.deepEqual([record.issues[0].stage, record.fatal], ["cleanup", true]);
});

test("when reporting a failure fails, a saved document stays saved and others fail", () => {
    // The record refuses its first issue, so the ordinary failure report throws.
    function refusingOnce() {
        const issues = [];
        let refused = false;
        issues.push = (...items) => {
            if (!refused) { refused = true; throw new Error("full"); }
            return Array.prototype.push.apply(issues, items);
        };
        return issues;
    }
    for (const [state, expected] of [["saved", "saved"], ["building", "failed"]]) {
        const context = { record: { state, issues: refusingOnce() }, artifact: { path: "/w/a.pdf" }, stage: "publication" };
        handleDocumentFailure(context, new Error("publication failed"));
        assert.equal(context.record.state, expected, state);
        assert.equal(context.record.fatal, true);
        assert.equal(context.record.issues.at(-1).stage, "failure-reporting");
    }
});

test("Stop and unexpected capture failures settle the group without starting inspection", async () => {
    for (const failure of [new UserCanceled(), new Error("Capture worker failed.")]) {
        const pending = Promise.withResolvers();
        const started = Promise.withResolvers();
        const closed = [];
        const context = { record: { pages: 0, issues: [] } };
        const group = [[0, { path: "/first.jpg" }], [1, { path: "/second.jpg" }]];
        const ports = {
            capturing: () => undefined,
            capture(source, index) {
                if (index === 1) { started.resolve(); }
                return {
                    ready: index === 0 ? Promise.reject(failure) : pending.promise,
                    close: () => closed.push(source.path)
                };
            },
            inspect: () => assert.fail("An interrupted capture group does not start metadata inspection")
        };
        const preparing = prepareGroup(ports, context, {}, group);
        await started.promise;
        try { assert.deepEqual(closed, []); }
        finally { pending.resolve("/private/second.jpg"); }
        await assert.rejects(preparing, (error) => error === failure);
        assert.equal(context.stage, "preparation");
        assert.equal(context.source, "/first.jpg");
        assert.deepEqual(closed, ["/first.jpg", "/second.jpg"]);
    }
});


test("only captured inputs are inspected, and a recoverable capture failure stays with its own source", async () => {
    const group = [[0, { path: "/first.jpg" }], [1, { path: "/second.jpg" }]];
    const failure = new OperationError("Could not capture a source.");
    const context = { record: { pages: 0, issues: [] } };
    const ports = {
        capturing: () => undefined,
        capture: (item, index) => ({ ready: index === 0 ? Promise.resolve(item.path) : Promise.reject(failure), close: () => undefined }),
        inspect(captures) { assert.deepEqual(captures, ["/first.jpg"]); return ["first facts"]; },
        verify(slot, observed) { assert.deepEqual(observed, { capture: "/first.jpg", facts: "first facts" }); },
        beginning: () => undefined,
        prepare: () => Promise.resolve({}),
        remove: () => undefined, prepared: () => undefined
    };
    const queue = { append: () => { context.stage = "import"; } };
    await assert.rejects(() => prepareGroup(ports, context, queue, group), (error) => error === failure);
    assert.deepEqual([context.record.pages, context.stage, context.source], [1, "preparation", "/second.jpg"]);
});

test("capture failure reaches the original source without starting an empty inspection", async () => {
    const failure = new OperationError("Could not capture a source.");
    const context = { record: { pages: 0, issues: [] } };
    const ports = {
        capturing: () => undefined,
        capture: () => ({ ready: Promise.reject(failure), close: () => undefined }),
        inspect: () => assert.fail("No metadata inspection after every capture failed")
    };
    await assert.rejects(() => prepareGroup(ports, context, {}, [[0, { path: "/first.jpg" }]]), (error) => error === failure);
    assert.deepEqual([context.stage, context.source], ["preparation", "/first.jpg"]);
});

test("an inspection fault is attributed to preparation before any file-specific finding", async () => {
    const context = { stage: "import", source: "/prior.jpg", record: { pages: 0, issues: [] } };
    const ports = {
        capturing: () => undefined,
        capture: () => ({ ready: Promise.resolve({}), close: () => undefined }),
        inspect() { throw new Error("Cannot inspect the group."); }
    };
    await assert.rejects(() => prepareGroup(ports, context, {}, [[0, { path: "/first.jpg" }]]), /Cannot inspect the group/u);
    assert.deepEqual([context.stage, context.source], ["preparation", "/first.jpg"]);
});

test("a later verification Stop prevents handoff of the earlier verified source", async () => {
    const context = { record: { pages: 0, issues: [] } };
    const group = [[0, { path: "/first.jpg" }], [1, { path: "/second.jpg" }]];
    const ports = {
        capturing: () => undefined,
        capture: (item, index) => ({ ready: Promise.resolve(index), close: () => undefined }),
        inspect: (captures) => captures,
        verify(slot, { capture }) { if (capture === 1) { throw new UserCanceled(); } return capture; },
        beginning: () => assert.fail("An interrupted inspection group cannot prepare earlier pages")
    };
    await assert.rejects(() => prepareGroup(ports, context, {}, group), UserCanceled);
    assert.deepEqual([context.record.pages, context.source], [0, "/second.jpg"]);
});

test("capture waves permit an oversized singleton and an exact byte-budget pair, and skip empty input", async () => {
    for (const [sizes, expected] of [[[70, 32, 32], [[0], [1, 2]]], [[], []]]) {
        const observed = [];
        const ports = {
            parallelism: 4, capturing: () => { observed.push([]); },
            capture: (item, index) => { observed.at(-1).push(index); return { ready: Promise.resolve(item), close: () => undefined }; },
            inspect: (captures) => captures, verify: (slot, report) => report,
            beginning: () => undefined, prepare: () => Promise.resolve({}), remove: () => undefined, prepared: () => undefined
        };
        const sources = sizes.map((size) => ({ path: "/page.jpg", admission: { size: String(size * 1024 * 1024) } }));
        await prepareDocument(ports, { sources }, { record: { pages: 0, issues: [] } }, { append: () => undefined });
        assert.deepEqual(observed, expected);
    }
});
