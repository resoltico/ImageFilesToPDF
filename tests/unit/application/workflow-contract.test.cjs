"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { execute: executeUseCase } = require("../../../src/application/workflow.js");
const { settings, fixture, exactFixture, workflowOptions } = require("../ports/fake-workflow.cjs");
const { createProgress } = require("../ports/fake-progress.cjs");
const { createConversionFixture } = require("../ports/fake-conversion.cjs");
const { treeOf } = require("../ports/fake-tree.cjs");
const { failedRun } = require("../../../src/core/outcomes.js");
const { UserCanceled } = require("../../../src/core/errors.js");
const run = (app, invocation, options) => executeUseCase(invocation, workflowOptions(app, options));
const execute = (app, invocation, { capabilities, report }) => run(app, invocation,
    { interaction: { kind: "unattended" }, capabilities, progress: report });
test("controller converts through the application ports and derives a complete receipt", async () => {
    const {app,caps}=fixture();
    const result=(await execute(app,{settings,timestamp:"",inputItems:["/source.png"]},{report:createProgress([]),capabilities:caps}));
    assert.equal(result.state,"complete");
    assert.equal(result.documents[0].state,"saved");
    assert.equal(result.documents[0].pages,1);
});

test("refused selection and conversion failures remain incomplete", async () => {
    const {app,caps}=fixture({faults: { run: ([, operation]) => operation === "thumbnail" ? new Error("damage") : undefined }});
    const result=(await execute(app,{settings,allowPartial:true,timestamp:"",inputItems:["/source.png","/notes.txt"]},{report:createProgress([]),capabilities:caps}));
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

test("elapsed includes review time and survives a backward wall-clock jump", async (context) => {
    context.mock.timers.enable({ apis: ["Date"], now: 0 });
    let duration = 0;
    const { app, caps } = fixture({ faults: { run([, operation]) {
        if (operation === "thumbnail") { context.mock.timers.setTime(30000); duration += 1000.2; }
    } } });
    const invocation = { settings, timestamp: "20261029_010203", inputItems: ["/source.png"] };
    const interaction = { kind: "interactive", settings() { context.mock.timers.tick(120000); duration += 120000; return settings; } };
    const result = await run(app, invocation, { interaction, capabilities: caps, duration: () => duration });
    assert.equal(result.state, "complete");
    assert.equal(result.elapsedMs, 121000);
    assert.equal(Date.now(), 30000);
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
        assert.ok(!receipt.issues.some(({ code }) => code === "input-refused"));
    }
});

test("empty and all-rejected selections neither request settings nor reclaim workspaces", async () => {
    for (const inputItems of [[], ["/notes.txt"]]) {
        const { app, caps } = fixture();
        const receipt = await run(app, { inputItems }, { interaction: { kind: "interactive", settings: () => assert.fail() },
            capabilities: caps, reclaim: () => assert.fail("Storage is not used for an empty selection.") });
        assert.deepEqual(receipt.diagnostics, []);
        assert.equal(receipt.rejected.length, inputItems.length);
        assert.equal(receipt.issues[0].code, "no-images");
    }
});

test("late teardown and reporting faults keep a confirmed output and elapsed time", async () => {
    const { app, caps } = fixture();
    const ticks = [1000, 2500];
    const receipt = await run(app, { settings, inputItems: ["/source.png"] }, { interaction: { kind: "unattended" },
        capabilities: caps, duration: () => ticks.shift(), close() { throw new Error("Helper close failed."); } });
    const result = failedRun(new Error("Transport failed."), receipt);
    assert.equal(result.documents[0].output, "/source.pdf");
    assert.deepEqual(result.destination, { kind: "beside-sources", mode: "combined" });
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
        duration() {
            if (clocks === 1) { throw new Error("Completion clock failed."); }
            clocks += 1;
            return 0;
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

test("a missing destination observation capability refuses setup without a raw property fault", async () => {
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

test("an exact plan and conversion share settings, order and destination before any workspace is opened", async () => {
    const { app, caps, operations } = exactFixture();
    const options = { capabilities: caps, operations, interaction: { kind: "unattended" }, reclaim: () => assert.fail("plan issued reclamation") };
    const invocation = { settings, inputItems: ["/page10.png", "/page2.png", "/page2.png"], order: "given",
        destination: { kind: "file", path: "/output/exact.pdf" } };
    const result = await run(app, { ...invocation, operation: "plan" }, options);
    assert.equal(result.state, "complete");
    assert.deepEqual(result.plan.documents, [{ target: { kind: "exact-file", path: "/output/exact.pdf", occupancy: "available" }, sources: ["/page10.png", "/page2.png"] }]);
    assert.deepEqual(result.duplicates, [{ path: "/page2.png", admitted: "/page2.png", kind: "image" }]);
    assert.ok(!app.events.some(([event]) => event === "createWorkspace"));
    const converted = await run(app, invocation, { ...options, reclaim: () => [] });
    assert.deepEqual(converted.documents.map(({ target, sources }) => [target.path, sources]), result.plan.documents.map(({ target, sources }) => [target.path, sources]));
    assert.equal(converted.documents[0].output, "/output/exact.pdf");
});

test("the directory plan reports occupancy and actual claims number generated PDFs", async () => {
    const { app, caps, operations } = exactFixture({ occupant: (file) => file === "/output/page10.pdf" ? { directory: false } : null });
    app.files.set("/output/page10.pdf", { identity: "existing", size: 1 });
    const invocation = { settings: { ...settings, mode: "separate" }, inputItems: ["/page10.png", "/page2.png"],
        destination: { kind: "directory", path: "/output/" } };
    const options = { capabilities: caps, operations, interaction: { kind: "unattended" } };
    const planned = await run(app, { ...invocation, operation: "plan" }, options);
    assert.equal(planned.state, "complete");
    assert.deepEqual(planned.plan.documents.map(({ target }) => target), [
        { kind: "exact-directory", path: "/output/page2.pdf", occupancy: "available" },
        { kind: "exact-directory", path: "/output/page10.pdf", occupancy: "occupied" }
    ]);
    const saved = await run(app, invocation, options);
    assert.deepEqual(saved.documents.map(({ output }) => output), ["/output/page2.pdf", "/output/page10 2.pdf"]);
    assert.equal(app.files.get("/output/page10.pdf").identity, "existing");
});

test("strict input failure keeps the ordered plan and gates conversion", async () => {
    const { app, caps, operations } = exactFixture();
    const request = { settings, inputItems: ["/notes.txt", "/page2.png"], destination: { kind: "file", path: "/output/target.pdf" } };
    const options = { capabilities: caps, operations, interaction: { kind: "unattended" } };
    const planned = await run(app, { ...request, operation: "plan" }, options);
    assert.equal(planned.state, "incomplete");
    assert.equal(planned.rejected[0].path, "/notes.txt");
    const refused = await run(app, request, options);
    assert.deepEqual(refused.issues.map(({ code, stage }) => [code, stage]), [["input-refused", "selection"]]);
    assert.deepEqual(refused.documents, []);
    assert.ok(!app.events.some(([event]) => event === "createWorkspace"));
});

test("Finder can revise a preview and accepts only the final page settings", async () => {
    const { app, caps, operations } = exactFixture();
    const stamps = [];
    const answer = (mode, destination) => ({ values: { ...settings, mode }, destination });
    const answers = [
        answer("combined", { kind: "file", path: "/output" }),
        answer("combined", { kind: "file", path: "/output/unused.pdf" }),
        answer("separate", { kind: "directory", path: "/output" })
    ];
    const previews = [];
    const interaction = {
        kind: "interactive",
        settings(context, issues) { stamps.push(issues?.[0]?.code); return answers.shift(); },
        preview(plan) { previews.push(plan.documents.map(({ target }) => target.path)); return previews.length === 2; },
        acceptSettings(accepted) { stamps.push(accepted.mode); }
    };
    const receipt = await run(app, { inputItems: ["/page2.png"] }, { capabilities: caps, operations, interaction });
    assert.deepEqual(previews, [["/output/unused.pdf"], ["/output/page2.pdf"]]);
    assert.deepEqual(stamps, [undefined, "destination-filename", undefined, "separate"]);
    assert.equal(receipt.documents[0].output, "/output/page2.pdf");
});

test("conversion opens the durable store and plans can run with its opening unavailable", async () => {
    const { app, caps, operations } = exactFixture();
    const accesses = [];
    const request = { settings, inputItems: ["/page2.png"], destination: { kind: "file", path: "/out/target.pdf" } };
    const options = {
        capabilities: { ...caps, storage: undefined }, operations, interaction: { kind: "unattended" },
        openStorage() { accesses.push("open"); return app.storage; },
        reclaim(storage) { assert.equal(storage, app.storage); accesses.push("reclaim"); return []; }
    };
    assert.equal((await run(app, { ...request, operation: "plan" }, options)).state, "complete");
    assert.deepEqual(accesses, []);
    assert.equal((await run(app, request, options)).state, "complete");
    assert.deepEqual(accesses, ["open", "reclaim"]);
});

test("a fault in Finder planning ends the run without asking for a correction", async () => {
    const { app, caps, operations } = exactFixture({ occupant() { throw new TypeError("Occupancy port fault."); } });
    let asks = 0;
    const interaction = {
        kind: "interactive",
        settings() {
            asks += 1;
            assert.equal(asks, 1);
            return { values: settings, destination: { kind: "file", path: "/out/target.pdf" } };
        },
        preview() { assert.fail("fault passed to preview"); }
    };
    const refused = await run(app, { inputItems: ["/page2.png"] }, { capabilities: caps, operations, interaction });
    assert.equal(refused.issues[0].code, "fault");
    assert.equal(refused.issues[0].message, "Occupancy port fault.");
    assert.equal(asks, 1);
});

test("advisory runs retain empty, partial and occupied plans without authorizing work", async () => {
    const cases = [
        { inputItems: [], issues: ["no-images"], rejected: [], documents: [] },
        { inputItems: ["/page2.png", "/notes.txt"], issues: [], rejected: ["/notes.txt"],
            documents: [{ target: { kind: "exact-file", path: "/out/result.pdf", occupancy: "available" }, sources: ["/page2.png"] }] },
        { inputItems: ["/page2.png"], issues: ["output-exists"], rejected: [],
            documents: [{ target: { kind: "exact-file", path: "/out/result.pdf", occupancy: "occupied" }, sources: ["/page2.png"] }] }
    ];
    for (const [index, sample] of cases.entries()) {
        const { app, caps, operations } = exactFixture({ occupant: () => index === 2 ? { directory: false } : null });
        const result = await run(app, {
            settings, inputItems: sample.inputItems, operation: "plan", allowPartial: true,
            destination: { kind: "file", path: "/out/result.pdf" }
        }, { capabilities: caps, operations, interaction: { kind: "unattended" }, reclaim: () => assert.fail("advisory reclamation") });
        assert.equal(result.state, "incomplete");
        assert.deepEqual(result.issues.map(({ code }) => code), sample.issues);
        assert.deepEqual(result.plan.documents, sample.documents);
        assert.deepEqual(result.rejected.map(({ path }) => path), sample.rejected);
        assert.deepEqual(result.documents, []);
        assert.equal(result.elapsedMs, undefined);
        assert.ok(!app.events.some(([event]) => event === "createWorkspace"));
    }
});

test("Finder requires an issue-free preview even if an adapter accepts a conflict", async () => {
    const { app, caps, operations } = exactFixture({ occupant: (file) => file.endsWith("/held.pdf") ? { directory: false } : null });
    const drafts = ["/out/held.pdf", "/out/fresh.pdf"];
    const notices = [];
    const selected = [];
    const interaction = {
        kind: "interactive",
        settings(context, issues, revision) {
            notices.push({ issues, revision });
            const path = drafts.shift();
            assert.ok(path, "unexpected return to settings");
            return { values: settings, destination: { kind: "file", path } };
        },
        preview({ documents }, issues) {
            assert.equal(selected.length, 0, "settings must not be persisted before preview acceptance");
            assert.ok(!app.events.some(([event]) => event === "createWorkspace"));
            assert.equal(issues.length, documents[0].target.path.endsWith("/held.pdf") ? 1 : 0);
            return true;
        },
        acceptSettings(value) { selected.push(value); }
    };
    const result = await run(app, { inputItems: ["/page2.png"] }, { capabilities: caps, operations, interaction });
    assert.deepEqual(notices, [{ issues: undefined, revision: undefined }, { issues: undefined, revision: true }]);
    assert.deepEqual(selected, [settings]);
    assert.equal(result.documents[0].output, "/out/fresh.pdf");
});

test("Stop during Finder preview planning settles without reopening settings", async () => {
    const { app, caps, operations } = exactFixture({ inspectParent() { throw new UserCanceled(); } });
    let attempts = 0;
    const interaction = {
        kind: "interactive",
        settings() {
            attempts += 1;
            assert.equal(attempts, 1);
            return { values: settings, destination: { kind: "file", path: "/out/target.pdf" } };
        },
        preview() { assert.fail("Stop reached consent"); },
        acceptSettings() { assert.fail("Stop persisted settings"); }
    };
    const result = await run(app, { inputItems: ["/page2.png"] }, { capabilities: caps, operations, interaction });
    assert.equal(result.state, "canceled");
    assert.deepEqual(result.documents, []);
    assert.equal(attempts, 1);
});
