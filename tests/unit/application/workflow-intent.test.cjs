"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");
const { execute } = require("../../../src/application/workflow.js");
const { OperationError, UserCanceled } = require("../../../src/core/errors.js");
const { exactFixture, fixture, settings, workflowOptions } = require("../ports/fake-workflow.cjs");
const { treeOf } = require("../ports/fake-tree.cjs");

const unattended = { kind: "unattended" };

test("the workflow carries the explicit source order and recursion option into the public plan", async () => {
    const { app, caps } = fixture({ files: ["/batch/10.png", "/batch/2.png", "/batch/nested/a.png"] });
    const tree = treeOf({ "/batch": ["nested", "10.png", "2.png"], "/batch/nested": ["a.png"] });
    const options = workflowOptions(app, { interaction: unattended, capabilities: { ...caps, tree } });
    const base = { operation: "plan", settings };
    const given = await execute({ ...base, order: "given", inputItems: ["/batch/10.png", "/batch/2.png"] }, options);
    assert.deepEqual(given.plan.documents[0].sources, ["/batch/10.png", "/batch/2.png"]);
    const recursive = await execute({ ...base, recursive: true, inputItems: ["/batch"] }, options);
    assert.ok(recursive.plan.documents[0].sources.includes("/batch/nested/a.png"));
    const shallow = await execute({ ...base, recursive: false, inputItems: ["/batch"] }, options);
    assert.ok(!shallow.plan.documents[0].sources.includes("/batch/nested/a.png"));
});

test("conversion refuses an exact destination with a timestamp before opening storage", async () => {
    const { app, caps, operations } = exactFixture();
    const request = { settings, timestamp: "20261201_010203", inputItems: ["/page2.png"],
        destination: { kind: "file", timestamp: "20261201_010203", path: "/out/result.pdf" } };
    const options = workflowOptions(app, { interaction: unattended, capabilities: caps, operations,
        reclaim() { assert.fail("Invalid intent reached storage."); } });
    const result = await execute(request, options);
    assert.deepEqual(result.issues.map(({ code, stage }) => [code, stage]), [["destination-timestamp", "request"]]);
    assert.deepEqual(result.documents, []);
});

test("an occupancy fault reports planning and a successful conversion has no advisory plan", async () => {
    const destination = { kind: "file", path: "/out/result.pdf" };
    const request = { settings, inputItems: ["/page2.png"], destination };
    const stalled = exactFixture({ occupant() { throw new TypeError("The occupancy adapter failed."); } });
    const error = await execute(request, workflowOptions(stalled.app, { interaction: unattended,
        capabilities: stalled.caps, operations: stalled.operations }));
    assert.deepEqual(error.issues.map(({ code, stage }) => [code, stage]), [["fault", "planning"]]);
    const normal = exactFixture();
    const saved = await execute(request, workflowOptions(normal.app, { interaction: unattended,
        capabilities: normal.caps, operations: normal.operations }));
    assert.equal(saved.documents[0].output, destination.path);
    assert.equal(Object.hasOwn(saved, "plan"), false);
});

test("an empty conversion stops before requesting a planning timestamp", async () => {
    const { app, caps } = fixture();
    const options = workflowOptions(app, { interaction: unattended, capabilities: caps,
        now() { assert.fail("An empty conversion entered planning."); } });
    const result = await execute({ settings, inputItems: [] }, options);
    assert.deepEqual(result.issues.map(({ code, stage }) => [code, stage]), [["no-images", "selection"]]);
    assert.equal(result.elapsedMs, undefined);
});

test("the Finder preview reports an estimate before consent", async () => {
    const { app, caps, operations } = exactFixture();
    const destination = { kind: "directory", path: "/out" };
    const interaction = {
        kind: "interactive",
        settings: () => ({ values: { ...settings, mode: "separate" }, destination }),
        preview({ documents }) {
            assert.deepEqual(documents, [{ target: { kind: "exact-directory", path: "/out/page2.pdf", occupancy: "available" }, sources: ["/page2.png"] }]);
            throw new UserCanceled();
        }
    };
    const result = await execute({ inputItems: ["/page2.png"] }, workflowOptions(app, { interaction, capabilities: caps, operations }));
    assert.equal(result.state, "canceled");
    assert.deepEqual(result.documents, []);
});

test("one fault in a multi-issue preview ends the interactive run without a retry", async () => {
    const issues = [{ code: "destination-unavailable", stage: "planning", message: "Directory unavailable." },
        { code: "fault", stage: "planning", message: "Adapter failed." }];
    const { app, caps, operations } = exactFixture();
    operations.outputName = () => { throw new OperationError("Unusable destination.", { issues }); };
    const destination = { kind: "directory", path: "/out" };
    let attempts = 0;
    const interaction = {
        kind: "interactive",
        settings() {
            attempts += 1;
            assert.equal(attempts, 1);
            return { values: { ...settings, mode: "separate" }, destination };
        },
        preview() { assert.fail("A preview with a fault requested consent."); }
    };
    const outcome = await execute({ inputItems: ["/page2.png"] }, workflowOptions(app, { interaction, capabilities: caps, operations }));
    assert.deepEqual(outcome.issues, issues);
    assert.deepEqual(outcome.documents, []);
});

test("an ordinary advisory naming refusal is labeled as planning when the draft is reopened", async () => {
    const { app, caps, operations } = exactFixture();
    operations.outputName = () => { throw new OperationError("Unusable name."); };
    const destination = { kind: "directory", path: "/out" };
    const answers = [];
    const interaction = {
        kind: "interactive",
        settings(context, issues) {
            answers.push(issues);
            if (answers.length === 2) { throw new UserCanceled(); }
            return { values: { ...settings, mode: "separate" }, destination };
        },
        preview() { assert.fail("A failed plan requested consent."); }
    };
    const outcome = await execute({ inputItems: ["/page2.png"] }, workflowOptions(app, { interaction, capabilities: caps, operations }));
    assert.equal(outcome.state, "canceled");
    assert.equal(answers.length, 2);
    assert.deepEqual(answers[1].map(({ code, stage }) => [code, stage]), [["operation", "planning"]]);
});

test("Finder consent cannot authorize an exact directory that was replaced after preview", async () => {
    for (const replaceAt of ["preview", "accepted"]) {
        let parent = "original";
        const { app, caps, operations } = exactFixture({ inspectParent: () => parent });
        const interaction = {
            kind: "interactive",
            settings: () => ({ values: settings, destination: { kind: "file", path: "/out/result.pdf" } }),
            preview() {
                if (replaceAt === "preview") { parent = "replacement"; }
                return true;
            },
            acceptSettings() {
                assert.equal(replaceAt, "accepted");
                parent = "replacement";
            }
        };
        const result = await execute({ inputItems: ["/page2.png"] }, workflowOptions(app, { capabilities: caps, operations, interaction }));
        assert.deepEqual(result.issues.map(({ code }) => code), ["destination-changed"]);
        assert.deepEqual(result.documents, []);
        assert.ok(!app.events.some(([event]) => event === "createWorkspace"));
    }
});


test("only the standalone advisory operation qualifies tools for inspection alone", async () => {
    const { app, caps } = fixture();
    const options = workflowOptions(app, { interaction: unattended, capabilities: caps });
    const requested = [];
    const { conversion } = options;
    options.conversion = (capability) => {
        requested.push(capability);
        return conversion(capability);
    };
    const request = { settings, inputItems: ["/source.png"] };
    const preview = await execute({ ...request, operation: "plan" }, options);
    const saved = await execute({ ...request, operation: "convert" }, options);
    assert.equal(preview.plan.documents[0].target.path, "/source.pdf");
    assert.equal(saved.documents[0].output, "/source.pdf");
    assert.deepEqual(requested, ["inspection", "conversion"]);
});

test("a failure opening storage stays in setup and a replacement at execution planning is refused", async () => {
    const request = { settings, inputItems: ["/page2.png"], destination: { kind: "file", path: "/out/result.pdf" } };
    const first = exactFixture();
    const setup = await execute(request, workflowOptions(first.app, {
        interaction: unattended, capabilities: { ...first.caps, storage: undefined }, operations: first.operations,
        openStorage() { throw new Error("Cannot open storage."); }
    }));
    assert.deepEqual(setup.issues.map(({ code, stage }) => [code, stage]), [["fault", "setup"]]);
    let reads = 0;
    const second = exactFixture({ inspectParent: () => String(reads += 1) });
    const refusal = await execute(request, workflowOptions(second.app, {
        interaction: unattended, capabilities: second.caps, operations: second.operations
    }));
    assert.deepEqual(refusal.issues.map(({ code, stage }) => [code, stage]), [["destination-changed", "planning"]]);
    assert.deepEqual(refusal.documents, []);
});

test("the engine refuses a non-PDF filename before looking at the selection", async () => {
    const { app, caps, operations } = exactFixture();
    const options = workflowOptions(app, { interaction: unattended, capabilities: caps, operations,
        prepareInputItems: () => assert.fail("An invalid exact destination cannot reach input preparation."),
        conversion: () => assert.fail("An invalid exact destination cannot reach selection.") });
    const result = await execute({ inputItems: ["/source.png"], settings, destination: { kind: "file", path: "/out/result.png" } }, options);
    assert.equal(result.issues[0].code, "destination-filename");
});

test("the workflow prepares operands after destination resolution and before tool checks", async () => {
    const { app, caps, operations } = exactFixture();
    const order = [];
    const options = workflowOptions(app, { interaction: unattended, capabilities: caps, operations: {
        ...operations, resolvePath(...args) { order.push("destination"); return operations.resolvePath(...args); },
        resolve() { assert.fail("An already resolved operand must be passed through."); }
    }, prepareInputItems(inputItems) {
        order.push("operands");
        assert.deepEqual(inputItems, ["/pattern.png"]);
        return [{ path: "/page10.png" }];
    } });
    const { conversion } = options;
    options.conversion = (capability) => {
        order.push(capability);
        return conversion(capability);
    };
    const result = await execute({ inputItems: ["/pattern.png"], settings, operation: "plan",
        destination: { kind: "file", path: "/out/result.pdf" } }, options);
    assert.deepEqual(order, ["destination", "operands", "inspection"]);
    assert.deepEqual(result.plan.documents[0].sources, ["/page10.png"]);
});

test("a strict plan only suggests partial conversion when it admitted an image", async () => {
    for (const [inputItems, expected] of [
        [["/notes.txt"], "Correct the inputs so at least one image can be included."],
        [["/source.png", "/notes.txt"], "Some requested inputs were refused. Correct the inputs or explicitly allow partial conversion."]
    ]) {
        const { app, caps } = fixture();
        const result = await execute({ inputItems, settings, operation: "plan" },
            workflowOptions(app, { interaction: unattended, capabilities: caps }));
        assert.equal(result.issues.find(({ code }) => code === "input-refused")?.message, expected);
    }
});

test("advisory planning neither reads the elapsed clock nor includes elapsedMs", async () => {
    const { app, caps } = fixture();
    const result = await execute({ settings, inputItems: ["/source.png"], operation: "plan" },
        workflowOptions(app, { interaction: unattended, capabilities: caps, duration() { assert.fail("A plan is untimed."); } }));
    assert.equal(result.state, "complete");
    assert.equal(Object.hasOwn(result, "elapsedMs"), false);
    assert.equal(Object.hasOwn(result.plan, "rasterBudgetLimitedPages"), false);
});

test("an advisory plan counts only the pages constrained by the raster budget", async () => {
    const inputItems = ["/large.png", "/small.png"];
    const { app, caps } = fixture({ files: inputItems });
    const conversion = {
        batches: (entries) => [entries],
        inspectBatch: () => [12000, 100].map((edge) => ({ format: "PNG", width: edge, height: edge,
            bands: 3, pages: 1, orientation: 1, sampleFormat: "uchar", interpretation: "srgb" }))
    };
    const result = await execute({ inputItems, operation: "plan", settings: { ...settings, resolutionLimit: 1017,
        paperSize: "Custom", customWidthMicrometres: 1000000, customHeightMicrometres: 1000000 } },
    workflowOptions(app, { interaction: unattended, capabilities: caps, conversion: () => conversion }));
    assert.equal(result.state, "complete");
    assert.equal(result.plan.rasterBudgetLimitedPages, 1);
});

test("an unexpected placement fault prevents a plan from being reported", async () => {
    const { app, caps } = fixture();
    const failure = new TypeError("The raster resolution could not be used.");
    const resolutionLimit = { valueOf() { throw failure; } };
    const result = await execute({ inputItems: ["/source.png"], operation: "plan", settings: { ...settings, resolutionLimit } },
        workflowOptions(app, { interaction: unattended, capabilities: caps }));
    assert.deepEqual(result.issues.map(({ code, stage, message }) => [code, stage, message]),
        [["fault", "planning", failure.message]]);
    assert.equal(Object.hasOwn(result, "plan"), false);
});

test("an untimed conversion still completes with confirmed output and omits the elapsed field", async () => {
    const { app, caps } = fixture();
    const result = await execute({ settings, inputItems: ["/source.png"], operation: "convert" },
        workflowOptions(app, { interaction: unattended, capabilities: caps, duration: undefined }));
    assert.equal(result.state, "complete");
    assert.equal(result.documents[0].output, "/source.pdf");
    assert.equal(Object.hasOwn(result, "elapsedMs"), false);
});
