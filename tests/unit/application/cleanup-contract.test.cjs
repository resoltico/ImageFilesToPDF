"use strict";
const test=require("node:test");
const assert=require("node:assert/strict");
const { createJob, runJob } = require("../ports/fake-job.cjs");
const {createConversionFixture}=require("../ports/fake-conversion.cjs");
const {imageOf}=require("../ports/fake-job.cjs");
const {UserCanceled}=require("../../../src/core/errors.js");
const {removeOwned,requireReleasedResources}=require("../../../src/application/owned-cleanup.js");
const settings={paperSize:"A4",orientation:"Portrait",marginPercent:"0",mode:"separate",resolutionLimit:72,quality:85,background:"#FFFFFF"};
const tools={vips:"/v/vips",vipsheader:"/v/vipsheader",pdfcpu:"/v/pdfcpu"};
async function fixture(faults={}){
    const app=createConversionFixture({files:["/a/1.png","/a/2.png"],faults});
    const job=(await createJob(app.operations,{...settings},"20261029_070000",{tools,storage:app.storage,destinationNames:app.destinationNames}));
    job.sources=app.sources;job.publication=app.publication;
    return {app,job};
}

for(const path of ["input-0","-page.png.v"]){
    test(`failed owned cleanup ${path} stops before more capture or publication`,async ()=>{
        const {app,job}=(await fixture({removeFile: (file) => file.includes(path) ? new Error("denied") : undefined}));
        if (path.endsWith(".v")) { app.bands = 4; }
        const images=[imageOf("/a/1.png"),imageOf("/a/2.png")];
        if (app.bands === 4) { images.forEach((image) => { image.admission.image.bands = 4; }); }
        const result=(await runJob(job,images));
        assert.equal(result.state,"incomplete");assert.deepEqual(result.documents.map((record)=>record.state),["failed","not-started"]);
        assert.equal(result.documents[0].fatal,true);
        assert.deepEqual(result.documents[0].issues, []);
        const diagnostics = result.diagnostics.filter(({ kind }) => kind === "workspace-cleanup");
        assert.equal(diagnostics.length, 1);
        assert.ok(diagnostics[0].problems.some((problem) => problem.path.includes(path)));
        assert.ok(!app.events.some(([action]) => action === "appendPage"));
        assert.ok(app.files.has("/a/1.png"));assert.ok(app.files.has("/a/2.png"));
    });
}

test("cleanup after a successful append stops the rest of the capture wave before encoding",async ()=>{
    const {app,job}=(await fixture({removeFile: (file) => file.includes("-page.png") ? new Error("denied") : undefined}));
    job.settings.mode = "combined";
    job.operations.preparationConcurrency = 2;
    const result=(await runJob(job,[imageOf("/a/1.png"),imageOf("/a/2.png")]));
    assert.deepEqual(result.documents[0].issues, []);
    assert.equal(result.diagnostics.filter(({ kind }) => kind === "workspace-cleanup").length, 1);
    assert.equal(app.events.filter(([action]) => action === "appendPage").length, 1);
    assert.equal(app.commands.filter(([, operation]) => operation === "thumbnail").length, 1);
    assert.equal(result.documents[0].pages, 1);
    assert.ok(!app.commands.some((command)=>command.includes("validate")));
    assert.equal(result.documents[0].state,"failed");
});

test("cleanup cancellation remains cancellation and never erases prior outcomes",async ()=>{
    const {job}=(await fixture({removeFile: new UserCanceled()}));
    const result=(await runJob(job,[imageOf("/a/1.png"),imageOf("/a/2.png")]));
    assert.equal(result.state,"canceled");assert.equal(result.documents[0].state,"canceled");
    assert.equal(result.documents[1].state,"not-started");
});

test("workspace removal failure is diagnostic after a confirmed saved document",async ()=>{
    const {job}=(await fixture({removeWorkspace: new Error("denied")}));
    const result=(await runJob(job,[imageOf("/a/1.png")]));
    assert.equal(result.state,"complete");assert.equal(result.documents[0].state,"saved");
    assert.equal(result.diagnostics[0].kind,"workspace-cleanup");
    assert.deepEqual(result.diagnostics[0].problems, [{ path: job.workspace, message: "denied" }]);
});

test("owned cleanup records paths, while successful and empty removal remain harmless",async ()=>{
    const {job} = await fixture({removeFile: new Error("denied")});
    removeOwned(job,"/owned");assert.equal(job.cleanupIssues[0].source,"/owned");
    assert.throws(()=>requireReleasedResources(job),(error)=>error.issues[0].code==="cleanup");
    const healthy = await fixture();
    removeOwned(healthy.job, "/absent");
    assert.deepEqual(healthy.job.cleanupIssues, []);
});

test("owned cleanup combines duplicate reports while keeping unrelated issues", async () => {
    const { aggregateWorkspaceCleanup } = require("../../../src/application/owned-cleanup.js");
    const { job } = await fixture();
    const file = `${job.workspace}/input-0`;
    const cleanup = { code: "cleanup", source: file, message: "Working file could not be removed." };
    const external = { ...cleanup, source: "/another/workspace/input-0" };
    const fault = { code: "fault", source: file, message: "Runtime failure." };
    const documents = [{ issues: [cleanup, external] }];
    const another = { ...cleanup, source: `${job.workspace}/input-1` };
    const issues = [cleanup, fault, another];
    job.progress.diagnostics.push(cleanup);
    aggregateWorkspaceCleanup(job, documents, issues);
    assert.deepEqual(documents[0].issues, [external]);
    assert.deepEqual(issues, [fault]);
    assert.deepEqual(job.progress.diagnostics, [{
        kind: "workspace-cleanup", message: "Some workspace files could not be removed.",
        problems: [{ path: file, message: cleanup.message }, { path: another.source, message: cleanup.message }]
    }]);
});
