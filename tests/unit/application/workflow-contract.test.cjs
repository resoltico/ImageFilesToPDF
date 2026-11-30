"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { execute: executeUseCase } = require("../../../src/application/workflow.js");
const { makeJob } = require("../ports/fake-job.cjs");
const { createProgress } = require("../ports/fake-progress.cjs");
const { createConversionFixture } = require("../ports/fake-conversion.cjs");
const { treeOf } = require("../ports/fake-tree.cjs");

const { failedRun } = require("../../../src/core/outcomes.js");
function run(app, invocation, { interaction, capabilities, progress = createProgress([]), ...extra }) {
    return executeUseCase(invocation, { interaction: { acceptSettings: () => undefined, ...interaction }, progress, capabilities: () => capabilities,
        operations: app.operations, conversion: () => makeJob(app).conversion,
        reclaim: () => [], now: () => new Date(), close: () => undefined, ...extra });
}

function execute(app, invocation, options) {
    return run(app, invocation, { interaction: { kind: "unattended" }, capabilities: options.capabilities, progress: options.report });
}
const settings = {paperSize:"A4",orientation:"Portrait",mode:"combined",resolutionLimit:72,quality:85,background:"#FFFFFF"};

function fixture(options = {}) {
    const app = createConversionFixture({ files:["/source.png"], ...options });
    const caps = {storage:app.storage,destinationNames:app.destinationNames,tree:treeOf({}),sources:app.sources,publication:app.publication};
    return {app,caps};
}

test("controller converts through the application ports and derives a complete receipt", async () => {
    const {app,caps}=fixture();
    const result=(await execute(app,{settings,timestamp:"",inputItems:["/source.png"]},{report:createProgress([]),capabilities:caps}));
    assert.equal(result.state,"complete");
    assert.equal(result.documents[0].state,"saved");
    assert.equal(result.documents[0].pages,1);
});

test("refused selection and conversion failures remain incomplete", async () => {
    const {app,caps}=fixture({faults: { run: ([, operation]) => operation === "thumbnail" ? new Error("damage") : undefined }});
    const result=(await execute(app,{settings,timestamp:"",inputItems:["/source.png","/notes.txt"]},{report:createProgress([]),capabilities:caps}));
    assert.equal(result.state,"incomplete");
    assert.equal(result.documents[0].state,"failed");
    assert.equal(result.rejected.length,1);
});

test("missing mandatory source capabilities refuse direct files at setup", async () => {
    const {app,caps}=fixture();
    assert.match((await execute(app,{settings,timestamp:"",inputItems:["/source.png"]},{report:createProgress([]),capabilities:{...caps,sources:null}})).issues[0].message,/Required filesystem/u);
    assert.ok(!app.commands.some((command)=>command.includes("thumbnail") && !command.some((argument) => argument.includes("nonexistent-image"))));
});

test("no-image outcomes retain rejection facts", async () => {
    const {app,caps}=fixture();
    const result=(await execute(app,{settings,timestamp:"",inputItems:["/notes.txt"]},{report:createProgress([]),capabilities:caps}));
    assert.equal(result.state,"incomplete");
    assert.equal(result.documents.length,0);
    assert.equal(result.rejected.length,1);
});

test("an unidentifiable selected source is refused before conversion",async ()=>{
    const {collectImageFiles}=require("../ports/fake-selection.cjs");
    const tree=treeOf({}, {}, {"/source.png":""});
    const result=(await collectImageFiles(createConversionFixture({files:["/source.png"]}),["/source.png"],tree));
    assert.equal(result.images.length,0);
    assert.deepEqual([result.rejected[0].code,result.rejected[0].reason],["unexaminable","This item could not be examined."]);
});

test("a combined pair exercises the backend command budget before import",async ()=>{
    const {app,caps}=fixture({files:["/source.png","/other.png"]});
    const result=(await execute(app,{settings,timestamp:"",inputItems:["/source.png","/other.png"]},{report:createProgress([]),capabilities:caps}));
    assert.equal(result.documents[0].pages,2);
    assert.equal(result.state,"complete");
});

test("unknown staged page size fails before import and retains source",async ()=>{
    const {app,caps}=fixture();
    const {facts} = app.publication;
    app.publication.facts=(path)=>path.endsWith("-page.png")?{identity:"",size:-1}:facts(path);
    const result=(await execute(app,{settings,timestamp:"",inputItems:["/source.png"]},{report:createProgress([]),capabilities:caps}));
    assert.equal(result.documents[0].state,"failed");
    assert.match(result.documents[0].issues[0].message,/Page size is unknown/u);
    assert.ok(app.files.has("/source.png"));
});

test("setup phases and the no-images branch close progress before a result can block",async ()=>{
    const {app,caps}=fixture();const events=[];
    const report={phase:(text)=>events.push(text),close:()=>events.push("closed"),diagnostics:[]};
    const result=(await execute(app,{settings,timestamp:"",inputItems:["/notes.txt"]},{report,capabilities:caps}));
    assert.equal(result.state,"incomplete");
    assert.deepEqual(events,["progressCheckingTools","progressFindingImages","closed"]);
});

test("elapsed measures processing and excludes time spent choosing settings", async (context) => {
    context.mock.timers.enable({ apis: ["Date"], now: 0 });
    const { app, caps } = fixture({ faults: { run([, operation]) {
        if (operation === "thumbnail") { context.mock.timers.tick(1000); }
        return undefined;
    } } });
    const invocation = { settings, timestamp: "20261029_010203", inputItems: ["/source.png"] };
    const interaction = { kind: "interactive" };
    interaction.settings = () => { context.mock.timers.tick(120000); return settings; };
    const result = (await run(app, invocation, { interaction, capabilities: caps }));
    assert.equal(result.state, "complete");
    assert.equal(result.elapsedMs, 1000);
    assert.equal(Date.now(), 121000);
});

test("progress is told the units of work and the image count before the job runs", async () => {
    const { app, caps } = fixture();
    const started = [];
    const report = createProgress([{ start: (units) => started.push(units), report: () => undefined, pause: () => undefined, close: () => undefined }]);
    const { expect } = report;
    const expected = [];
    report.expect = (plan) => { expected.push(plan); expect(plan); };
    await execute(app, { settings, timestamp: "", inputItems: ["/source.png"] }, { report, capabilities: caps });
    // The last expectation is the job's: one image and the combined PDF.
    assert.deepEqual(expected.at(-1), { units: 2, images: 1 });
    assert.equal(started.at(-1), 2);
});

test("review acceptance is recorded and cancellation creates no writable job", async () => {
    const invocation = { inputItems: ["/source.png", "/notes.txt"] };
    for (const accept of [false, true]) {
        const { app, caps } = fixture();
        const calls = [];
        const receipt = await run(app, invocation, { capabilities: caps, interaction: {
            kind: "interactive",
            review(context) { calls.push("review"); assert.equal(context.rejected[0].path, "/notes.txt"); return accept; },
            settings() { calls.push("settings"); return settings; }
        } });
        assert.deepEqual(calls, accept ? ["review", "settings"] : ["review"]);
        assert.equal(receipt.documents.length, accept ? 1 : 0);
        assert.equal(receipt.reviewed, accept ? true : undefined);
        assert.equal(receipt.state, accept ? "incomplete" : "canceled");
    }
});

test("empty and all-rejected selections keep workspace diagnostics without requesting settings", async () => {
    for (const inputItems of [[], ["/notes.txt"]]) {
        const { app, caps } = fixture();
        const diagnostic = { code: "workspace-retained", message: "Retained workspace." };
        const receipt = await run(app, { inputItems }, { interaction: { kind: "interactive", settings: () => assert.fail() },
            capabilities: caps, reclaim: () => [diagnostic] });
        assert.deepEqual(receipt.diagnostics, [diagnostic]);
        assert.equal(receipt.rejected.length, inputItems.length);
        assert.equal(receipt.issues[0].code, "no-images");
    }
});

test("late teardown and reporting faults keep a confirmed output and elapsed time", async () => {
    const { app, caps } = fixture();
    const ticks = [0, 1000, 2500];
    const receipt = await run(app, { settings, inputItems: ["/source.png"] }, { interaction: { kind: "unattended" },
        capabilities: caps, now: () => new Date(ticks.shift()), close() { throw new Error("Helper close failed."); } });
    const result = failedRun(new Error("Transport failed."), receipt);
    assert.equal(result.documents[0].output, "/source.pdf");
    assert.equal(result.elapsedMs, 1500);
    assert.deepEqual(result.issues.map(({ stage }) => stage), ["cleanup", "reporting"]);
});

test("interactive settings retry keeps the same admitted preview and delays writes", async () => {
    const { app, caps } = fixture();
    const requests = [];
    const accepted = [];
    const receipt = await run(app, { inputItems: ["/source.png"] }, { capabilities: caps, interaction: {
        kind: "interactive",
        acceptSettings(value) { accepted.push(value); },
        settings(context, issues) {
            assert.ok(!app.events.some(([event]) => event === "createWorkspace"));
            requests.push([context, issues]);
            return issues ? settings : { ...settings, quality: 101 };
        }
    } });
    assert.equal(receipt.state, "complete");
    assert.equal(requests.length, 2);
    assert.equal(requests[0][0], requests[1][0]);
    assert.equal(requests[1][1][0].field, "quality");
    assert.deepEqual(accepted, [settings]);
});

test("clock and observer teardown faults cannot prevent native teardown or erase a save", async () => {
    const { app, caps } = fixture();
    const progress = createProgress([]);
    progress.close = () => { throw new Error("Progress teardown failed."); };
    let closed = false;
    let clocks = 0;
    const receipt = await run(app, { settings, inputItems: ["/source.png"] }, {
        interaction: { kind: "unattended" }, capabilities: caps, progress,
        now() {
            if (clocks === 2) { throw new Error("Completion clock failed."); }
            clocks += 1;
            return new Date(0);
        },
        close: () => { closed = true; }
    });
    assert.equal(closed, true);
    assert.equal(receipt.documents[0].state, "saved");
    assert.deepEqual(receipt.issues.map(({ stage, message }) => [stage, message]),
        [["execution", "Completion clock failed."], ["cleanup", "Progress teardown failed."]]);
});

test("workflow reports unexpected refusals at the stage that failed", async () => {
    const fault = new TypeError("Fixture port failed.");
    for (const stage of ["setup", "selection", "settings-interaction", "execution"]) {
        const { app, caps } = fixture();
        const invocation = { settings, inputItems: ["/source.png"] };
        const events = [];
        const progress = createProgress([]);
        progress.pause = () => events.push("pause");
        const fail = () => { throw fault; };
        const interaction = { kind: "interactive", settings() {
            assert.deepEqual(events, ["pause"]);
            if (stage === "settings-interaction") { fail(); }
            return settings;
        } };
        if (stage === "selection") { app.operations.resolve = fail; }
        if (stage === "execution") { app.operations.createWorkspace = fail; }
        const result = await run(app, invocation, { interaction, progress, capabilities: caps,
            ...(stage === "setup" ? { conversion: fail } : {}) });
        assert.equal(result.elapsedMs, undefined);
        assert.deepEqual(result.documents, []);
        assert.deepEqual(result.rejected, []);
        assert.deepEqual(result.issues.map(({ stage: boundary, code, message }) => [boundary, code, message]),
            [[stage, "fault", fault.message]]);
    }
});

test("a missing name-group capability refuses setup without a raw property fault", async () => {
    const { app, caps } = fixture();
    const result = await run(app, { settings, inputItems: ["/source.png"] }, {
        interaction: { kind: "unattended" }, capabilities: { ...caps, destinationNames: undefined }
    });
    assert.equal(result.state, "setup-failed");
    assert.match(result.issues[0].message, /Required filesystem/u);
});

test("inspection refusals replace admission candidates in an empty outcome", async () => {
    const { app, caps } = fixture({ bands: 0 });
    app.bands = 0;
    const result = await run(app, { inputItems: ["/source.png"], settings }, {
        interaction: { kind: "unattended" }, capabilities: caps
    });
    assert.deepEqual(result.documents, []);
    assert.equal(result.issues[0].code, "no-images");
    assert.deepEqual(result.rejected.map(({ path, stage }) => [path, stage]), [["/source.png", "inspection"]]);
    assert.equal(Object.hasOwn(result, "elapsedMs"), false);
});
