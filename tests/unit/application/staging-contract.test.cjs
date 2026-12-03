"use strict";
const test=require("node:test");
const assert=require("node:assert/strict");
const {importBatch,validatePdf}=require("../../../src/application/staging.js");
const {createConversionFixture}=require("../ports/fake-conversion.cjs");
const {makeJob}=require("../ports/fake-job.cjs");
const { OperationError } = require("../../../src/core/errors.js");

for(const [operation,label] of [["import","creating PDF pages"],["info","counting the pages"],["validate","validating PDF"]]){
    test(`backend failures identify the document stage: ${operation}`,async ()=>{
        const host=createConversionFixture({files:["/stage.pdf","/page.jpg"],faults: { run([, verb]) {
            if (verb === operation) { return new Error("failed"); }
            return verb === "info" ? "Page count: 1" : undefined;
        } }});
        const job=makeJob(host);job.parts.set("/stage.pdf",[]);
        await assert.rejects(async ()=>operation==="import"?(await importBatch(job,"/stage.pdf",["/page.jpg"],{relativeScale:1})):(await validatePdf(job,"/stage.pdf",1)),(error)=>error.message.includes(`while ${label}`));
    });
}

test("strict validation announces its phase and refuses missing partial documents",async ()=>{
    const host=createConversionFixture({files:["/stage.pdf"],faults: { run: ([, verb]) => verb === "info" ? "Page count: 1" : undefined }});const job=makeJob(host);job.parts.set("/stage.pdf",[]);const phases=[];
    job.progress.phase=(phase)=>phases.push(phase);(await validatePdf(job,"/stage.pdf",1));
    assert.deepEqual(phases,["progressValidatingPdf"]);
    await assert.rejects(()=>validatePdf(makeJob(createConversionFixture()),"/absent.pdf",1),/partial PDF is not a file with anything in it/u);
});


test("successful page count does not authorize strict validation when the candidate cannot be re-observed", async () => {
    const staged = "/stage.pdf";
    const host = createConversionFixture({ files: [staged] });
    const denied = new Error("Candidate observation failed.");
    const { facts } = host.publication;
    host.publication.facts = (file) => {
        if (host.commands.some((argv) => argv[1] === "info")) { throw denied; }
        return facts(file);
    };
    host.files.set(staged, { identity: "original", size: 33, version: "1", pages: 1 });
    await assert.rejects(() => validatePdf(makeJob(host), staged, 1), (error) =>
        /private PDF changed/u.test(error.message) && error.cause === denied);
    assert.deepEqual(host.commands.map((argv) => argv[1]), ["info"]);
});

test("nonempty candidate bytes cannot start validation without a native identity", async () => {
    const staged = "/stage.pdf";
    const host = createConversionFixture({ files: [staged] });
    host.files.set(staged, { identity: "", size: 33, pages: 1 });
    await assert.rejects(() => validatePdf(makeJob(host), staged, 1), /private PDF changed/u);
    assert.deepEqual(host.commands, []);
});

test("a failed PDF check retains both the inspection error and the changed candidate issue", async () => {
    const staged = "/owned/candidate.pdf";
    const failure = new OperationError("PDF inspection could not finish.");
    let version = "1";
    const job = {
        operations: { verifyFile: (file) => assert.equal(file, staged) },
        publication: { facts: () => ({ identity: "native-file", size: 33, version }) },
        conversion: {
            pageCount() {
                version = "2";
                throw failure;
            },
            validate: () => assert.fail("Strict validation cannot start after a changed candidate")
        }
    };
    await assert.rejects(() => validatePdf(job, staged, 1), (error) => {
        assert.equal(error.cause, failure);
        assert.deepEqual(error.issues.map(({ code, stage, message }) => [code, stage, message]), [
            ["fault", "validation", "The private PDF changed while its contents were being verified."],
            ["operation", "validation", failure.message]
        ]);
        return true;
    });
});


test("the strict validation announcement cannot authorize a replacement candidate", async () => {
    const staged = "/stage.pdf";
    const host = createConversionFixture({ files: [staged] });
    host.files.set(staged, { identity: "original", size: 33, version: "1", pages: 1 });
    const job = makeJob(host);
    job.progress.phase = () => { host.files.set(staged, { ...host.files.get(staged), version: "2" }); };
    await assert.rejects(() => validatePdf(job, staged, 1), /private PDF changed/u);
    assert.deepEqual(host.commands.map((argv) => argv[1]), ["info"]);
});
