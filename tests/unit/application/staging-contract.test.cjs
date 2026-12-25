"use strict";
const test=require("node:test");
const assert=require("node:assert/strict");
const {validatePdf}=require("../../../src/application/staging.js");
const {createConversionFixture}=require("../ports/fake-conversion.cjs");
const {makeJob}=require("../ports/fake-job.cjs");
const { OperationError } = require("../../../src/core/errors.js");

test("page observations accompany the confirmed file version", async () => {
    const host = createConversionFixture({ files: ["/stage.pdf"] });
    const job = makeJob(host);
    const pageFacts = [{ sourceIndex: 0, width: 64, height: 48 }];
    job.operations.readPdf = (file, original, expected, observe) => {
        observe(pageFacts);
        return pageFacts.length;
    };
    const result = await validatePdf(job, "/stage.pdf", 1);
    assert.deepEqual(result.pageFacts, pageFacts);
    assert.equal(result.identity, host.publication.facts("/stage.pdf").identity);
});

test("read-back failure keeps the original diagnostic when the owned PDF stays unchanged", async () => {
    const failure = new OperationError("The read could not finish.");
    const host = createConversionFixture({ files: ["/stage.pdf"], faults: { readPdf: failure } });
    await assert.rejects(validatePdf(makeJob(host), "/stage.pdf", 1), (error) => error === failure);
});

test("strict validation announces its phase and refuses missing partial documents",async ()=>{
    const host=createConversionFixture({files:["/stage.pdf"],faults: { readPdf: () => 1 }});const job=makeJob(host);const phases=[];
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
        if (host.events.some(([name]) => name === "readPdf")) { throw denied; }
        return facts(file);
    };
    host.files.set(staged, { identity: "original", size: 33, version: "1", pages: 1 });
    await assert.rejects(() => validatePdf(makeJob(host), staged, 1), (error) =>
        /private PDF changed/u.test(error.message) && error.cause === denied);
    assert.deepEqual(host.events, [["readPdf", staged]]);
});

test("nonempty candidate bytes cannot start validation without a native identity", async () => {
    const staged = "/stage.pdf";
    const host = createConversionFixture({ files: [staged] });
    host.files.set(staged, { identity: "", size: 33, pages: 1 });
    const job = makeJob(host);
    const phases = [];
    job.progress.phase = (phase) => phases.push(phase);
    await assert.rejects(() => validatePdf(job, staged, 1), /private PDF changed/u);
    assert.deepEqual(phases, []);
    assert.deepEqual(host.events, []);
});

test("a failed PDF check retains both the inspection error and the changed candidate issue", async () => {
    const staged = "/owned/candidate.pdf";
    const failure = new OperationError("PDF inspection could not finish.");
    let version = "1";
    const job = {
        operations: {
            verifyFile: (file) => assert.equal(file, staged),
            readPdf() {
                version = "2";
                throw failure;
            }
        },
        publication: { facts: () => ({ identity: "native-file", size: 33, version }) },
        progress: { phase: () => undefined }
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
    assert.deepEqual(host.events, []);
});
