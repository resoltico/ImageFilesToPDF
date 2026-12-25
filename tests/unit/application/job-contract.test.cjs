"use strict";
const test=require("node:test");
const assert=require("node:assert/strict");
const { createJob, runJob } = require("../ports/fake-job.cjs");
const { unitsOf } = require("../../../src/application/job.js");
const {createConversionFixture}=require("../ports/fake-conversion.cjs");
const {imageOf}=require("../ports/fake-job.cjs");
const {createProgress}=require("../ports/fake-progress.cjs");
const settings={paperSize:"A4",orientation:"Portrait",marginPercent:"0",mode:"combined",resolutionLimit:72,quality:85,background:"#FFFFFF"};
const tools={vips:"/v/vips",vipsheader:"/v/vipsheader",pdfcpu:"/v/pdfcpu"};
const stamp="20261029_070000";

async function jobFixture(mode="combined",faults={}) {
    const app=createConversionFixture({files:["/a/1.png","/a/2.png"],faults});
    const job=(await createJob(app.operations,{...settings,mode},stamp,{tools,storage:app.storage,destinationNames:app.destinationNames}));
    const events=[];
    job.sources=app.sources;job.publication=app.publication;
    job.progress=createProgress([{start:(units)=>events.push(["expect",units]),report:(done,text,detail)=>events.push([done,text,detail])}]);
    const {beginning}=job.progress;
    job.progress.beginning=(index,name)=>{events.push(["source",index,name]);beginning(index,name);};
    job.progress.expect({units:mode === "combined" ? 3 : 2,images:2});
    return {job,app,events};
}

test("job carries validated settings, exact geometry, ownership and explicit progress units",async ()=>{
    const {job}=(await jobFixture());
    assert.equal(job.timestamp,stamp);assert.equal(typeof job.operations.writePdf, "function");
    assert.deepEqual(job.settings,settings);
    assert.deepEqual(job.geometry,{widthPoints:595.2756,heightPoints:841.8898, insetPoints: 0,resolutionLimit:72,background:{red:255,green:255,blue:255}});
    assert.ok([...job.artifacts.values()].every(artifact=>artifact.state==="released"));
    assert.equal(unitsOf(settings,2),3);assert.equal(unitsOf({...settings,mode:"separate"},2),2);
    job.progress.phase("Checking");assert.deepEqual(job.progress.diagnostics,[]);
});


for(const mode of ["combined","separate"]) {
    test(`${mode} source positions, completion events, and output paths follow the plan`,async ()=>{
        const {job,app,events}=(await jobFixture(mode));
        job.operations.preparationConcurrency = 1;
        const result=(await runJob(job,[imageOf("/a/1.png"),imageOf("/a/2.png")]));
        assert.equal(result.state,"complete");
        assert.deepEqual(events.filter((event)=>event[0]==="source").map((event)=>event.slice(1)),[[1,"1.png"],[2,"2.png"]]);
        assert.deepEqual(events.filter(([, phase]) => phase === "Capturing and checking images").map((event) => event[2]), ["0 of 2", "1 of 2"]);
        assert.equal(events.at(-1)[0],mode==="combined"?3:2);
        assert.equal(events.at(-1)[1],"Saved");
        assert.deepEqual(result.documents.map((document)=>document.output),mode==="combined"?["/a/Images 2026-10-29 at 07.00.00.pdf"]:["/a/1.pdf","/a/2.pdf"]);
        assert.ok(app.events.some(([event]) => event === "removeWorkspace"));
    });
}

test("ordinary separate failures advance attempted-work progress and continue",async ()=>{
    const {job,events}=(await jobFixture("separate",{run: ([, operation]) => operation === "thumbnail" ? new Error("damage") : undefined}));
    const result=(await runJob(job,[imageOf("/a/1.png"),imageOf("/a/2.png")]));
    assert.deepEqual(result.documents.map((document)=>document.state),["failed","failed"]);
    assert.equal(events.at(-1)[0],2);assert.equal(events.at(-1)[1],"Finished");
});

test("unconfirmed validated work keeps the workspace even after unexpected publication faults",async ()=>{
    const {job,app}=(await jobFixture("combined",{copyBeside: new Error("recovery denied")}));
    job.publication.link=()=>{throw new TypeError("bridge fault");};
    const result=(await runJob(job,[imageOf("/a/1.png")]));
    assert.equal(result.documents[0].state,"recovered");
    assert.equal(job.artifacts.size,1);
    assert.ok(!app.events.some(([event]) => event === "removeWorkspace"));
});

test("a job accepts an explicitly supplied inert progress capability",async ()=>{
    const app=createConversionFixture();
    const job=(await createJob(app.operations,settings,stamp,{tools,storage:app.storage,destinationNames:app.destinationNames}));
    job.progress.phase("Checking");assert.deepEqual(job.progress.diagnostics,[]);
});

async function longPathFixture() {
    const sources=Array.from({length:35},(unused,index)=>`/a/${index}.png`);
    const app=createConversionFixture({files:sources});
    const job=(await createJob(app.operations,settings,stamp,{tools,storage:app.storage,destinationNames:app.destinationNames}));
    Object.assign(job,{sources:app.sources,publication:app.publication,tools:{...tools,pdfcpu:"/opt/homebrew/Cellar/pdfcpu/0.16.4/bin/pdfcpu"}});
    job.workspace=`/${[246,246,246,245].map((width)=>"'".repeat(width)).join("/")}/ImageFilesToPDF.x`;
    const counts=[];const original=job.operations.run;
    job.operations.run=(command, label)=>{if(command.includes("thumbnail")){counts.push([...app.files.keys()].filter((path)=>path.endsWith("-page.png")).length);}return original(command, label);};
    return {app,job,counts,sources};
}

test("page staging stays bounded to one prepared raster with long paths",async ()=>{
    const {app,job,counts,sources}=(await longPathFixture());
    const result=(await runJob(job,sources.map(imageOf)));
    assert.equal(result.state,"complete");assert.equal(Math.max(...counts), 0);
    assert.equal(app.events.filter(([kind]) => kind === "appendPage").length, sources.length);
});

test("a confirmed PDF survives a later executor fault and workspace teardown failure", async () => {
    const { runJob: executeJob } = require("../../../src/application/job.js");
    const { job } = await jobFixture("separate");
    job.plans = [
        { sources: [imageOf("/a/1.png")], target: { kind: "automatic", path: "/a/1.pdf" } },
        { get sources() { throw new TypeError("executor bug"); } }
    ];
    job.operations.removeWorkspace = () => { throw new Error("workspace teardown bug"); };
    const result = { documents: [], issues: [] };
    await executeJob(job, result);
    assert.deepEqual(result.documents.map(({ output, state }) => [output, state]), [["/a/1.pdf", "saved"]]);
    assert.deepEqual(result.issues.map(({ code, stage, message }) => [code, stage, message]), [
        ["fault", "execution", "executor bug"], ["fault", "cleanup", "workspace teardown bug"]
    ]);
});


test("PDF writing, validation and publication clear image detail and new images restore their name", async () => {
    const phases = ["Creating PDF", "Validating PDF", "Saving PDF"];
    for (const mode of ["combined", "separate"]) {
        const { job, events } = (await jobFixture(mode));
        assert.equal((await runJob(job, [imageOf("/a/1.png"), imageOf("/a/2.png")])).state, "complete");
        const documents = events.filter((event) => phases.includes(event[1]));
        assert.deepEqual(new Set(documents.map((event) => event[1])), new Set(phases));
        assert.equal(documents.filter(([, description]) => description === "Creating PDF").length, mode === "combined" ? 1 : 2);
        assert.ok(documents.every((event) => event[2] === ""), JSON.stringify(documents));
        for (const name of ["1.png", "2.png"]) {
            assert.ok(events.some((event) => event[1] === "Preparing" && event[2].endsWith(`— ${name}`)), name);
        }
    }
});

test("writing, validation and cleanup keep their progress and ownership boundaries", async () => {
    const { job, app, events } = (await jobFixture("combined"));
    const { readPdf } = job.operations;
    const { write } = job.storage;
    let retained = false;
    let markerValidated = false;
    job.storage.write = (path, text) => {
        assert.ok(path.endsWith("/retain"));
        assert.deepEqual(JSON.parse(text), {
            version: 9, file: "staged-0.pdf", intended: "/a/1.pdf", pages: 1, claim: null, staging: [], validationPending: true
        });
        retained = true;
        write(path, text);
    };
    job.operations.readPdf = (...args) => {
        assert.equal(retained, true);
        assert.equal(markerValidated, false);
        return readPdf(...args);
    };
    job.storage.rememberValidated = () => {
        assert.equal(app.events.some(([event]) => event === "readPdf"), true);
        markerValidated = true;
    };
    const { link } = job.publication;
    job.publication.link = (...args) => {
        assert.equal(markerValidated, true);
        return link(...args);
    };
    const outcome = (await runJob(job, [imageOf("/a/1.png")]));
    assert.equal(outcome.state, "complete");
    assert.equal(events.filter(([, description]) => description === "Creating PDF").length, 1);
    assert.ok(events.some(([done, description]) => done === 1 && description === "Validating PDF"));
    assert.deepEqual(outcome.issues, []);
    assert.deepEqual(outcome.documents[0].issues, []);
    assert.equal(markerValidated, true);
    assert.ok(app.events.some(([event]) => event === "removeWorkspace"));
});

test("capture and ordered encoding each have a Stop checkpoint and truthful progress", async () => {
    const { job, events } = await jobFixture("combined");
    const { capture } = job.sources;
    job.sources.capture = (from, to) => {
        events.push(["capture", from]);
        return capture(from, to);
    };
    job.operations.checkpoint = () => events.push(["checkpoint"]);
    const result = await runJob(job, [imageOf("/a/1.png")]);
    assert.equal(result.state, "complete");
    assert.deepEqual(events.slice(1, 7), [
        [0, "Capturing and checking images", "0 of 2"],
        ["checkpoint"],
        ["capture", "/a/1.png"],
        ["source", 1, "1.png"],
        [0, "Preparing", "1 of 2 — 1.png"],
        ["checkpoint"]
    ]);
});

test("an empty selection does not reclaim workspaces", async () => {
    const { execute } = require("../../../src/application/workflow.js");
    const { treeOf } = require("../ports/fake-tree.cjs");
    const { conversionOperations } = require("../ports/fake-job.cjs");
    const host = createConversionFixture(), progress = createProgress([]);
    const options = {
        operations: host.operations, progress, conversion: () => conversionOperations(host.operations, tools), close: () => undefined,
        capabilities: () => ({ tree: treeOf({}), sources: host.sources, publication: host.publication, storage: host.storage, destinationNames: host.destinationNames }),
        reclaim: () => assert.fail("An empty selection should leave storage alone."), now: () => new Date(),
        interaction: { kind: "unattended" }
    };
    (await execute({ inputItems: [] }, options));
    assert.deepEqual(progress.diagnostics, []);
});

test("a failed owned-page release stops before another native write and is included in diagnostics", async () => {
    const { job, app } = (await jobFixture());
    const prior = { code: "cleanup", stage: "cleanup", message: "A previously owned page could not be released." };
    job.cleanupIssues.push(prior);
    const result = await runJob(job, [imageOf("/a/1.png")]);
    assert.equal(result.documents[0].fatal, true);
    assert.deepEqual(result.diagnostics, [prior]);
    assert.ok(!app.commands.some((command) => command.includes("thumbnail")));
});

test("empty prepared output cannot reach the writer and is removed", async () => {
    const { job, app } = (await jobFixture());
    const {facts} = job.publication;
    job.publication.facts = (file) => file.endsWith("-page.png") ? { identity: "fixture-page", size: 0 } : facts(file);
    const result = await runJob(job, [imageOf("/a/1.png")]);
    assert.equal(result.documents[0].state, "failed");
    assert.match(result.documents[0].issues[0].message, /Page size is unknown/u);
    assert.ok(![...app.files.keys()].some((file) => file.endsWith("-page.png")));
    assert.ok(!app.events.some(([kind]) => kind === "appendPage"));
});

test("mandatory cleanup failure immediately before validation prevents the validator from writing", async () => {
    const { job, app } = (await jobFixture());
    const { writePdf } = job.operations;
    const failure = { code: "cleanup", stage: "cleanup", message: "Pre-validation cleanup failed." };
    job.operations.writePdf = async (...args) => {
        const expectation = await writePdf(...args);
        job.cleanupIssues.push(failure);
        return expectation;
    };
    const result = await runJob(job, [imageOf("/a/1.png")]);
    assert.equal(result.documents[0].state, "failed");
    assert.ok(result.documents[0].issues.some((issue) => issue.message === failure.message));
    assert.ok(app.events.some(([event]) => event === "appendPage"));
    assert.ok(!app.events.some(([event]) => event === "readPdf"));
});

test("a marker inspection fault remains visible and prevents workspace removal", async () => {
    const { job, app } = (await jobFixture());
    job.storage.entries = () => { throw new TypeError("Workspace marker inspection failed."); };
    const result = await runJob(job, []);
    assert.deepEqual(result.issues.map(({ code, stage, message }) => [code, stage, message]), [
        ["fault", "cleanup", "Workspace marker inspection failed."]
    ]);
    assert.ok(!app.events.some(([event]) => event === "removeWorkspace"));
});

test("a prepared page of unknown size is removed before the document fails", async () => {
    const { job, app } = await jobFixture();
    const { facts } = job.publication;
    job.publication = { ...job.publication, facts: (path) => (path.endsWith(".jpg") || path.endsWith(".png") && path.includes("page") ? { identity: "", size: 0 } : facts(path)) };
    const result = await runJob(job, [imageOf("/a/1.png")]);
    assert.equal(result.documents[0].state, "failed");
    assert.ok(app.events.some(([event, path]) => event === "removeFile" && /page/u.test(path)), JSON.stringify(app.events));
});
