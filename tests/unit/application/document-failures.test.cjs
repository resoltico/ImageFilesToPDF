"use strict";
const test=require("node:test");
const assert=require("node:assert/strict");
const {executeDocuments}=require("../../../src/application/documents.js");
const {IssueError,OperationError,UserCanceled}=require("../../../src/core/errors.js");
const {message}=require("../../../src/core/messages.js");
const {runOutcome}=require("../../../src/core/outcomes.js");
const {fixture}=require("./fixture-documents.cjs");

for (const thrown of [null, undefined, new TypeError("publication fault")]) {
    test(`saved outputs survive second publication throwing ${String(thrown)}`, async () => {
        const sample = fixture(3, {mode:"separate"}); const {publish} = sample.ports;
        sample.ports.publish = (path, destination) => { if (path === "/work/1.pdf") { throw thrown; } return publish(path, destination); };
        const records = (await executeDocuments(sample.ports, sample.plans));
        assert.deepEqual(records.map(record => record.state), ["saved", "failed", "not-started"]);
        assert.equal(records[0].output, "/out/0.pdf.actual");
        assert.equal(Object.hasOwn(records[1], "recovery"), false);
        assert.deepEqual([records[1].issues[0].stage,records[1].issues.length],["publication",2]);
        assert.deepEqual([records[1].issues[1].code,records[1].issues[1].stage,records[1].issues[1].message],
            ["fault","publication",message("publicationOriginalUnknown")]);
        assert.ok(!sample.events.some(([kind, path]) => kind === "remove" && path === "/work/1.pdf"));
    });
}

test("allocation faults after a commit preserve saved output and stop later work", async () => {
    const sample = fixture(3, {mode:"separate"});
    const {allocate}=sample.ports;
    sample.ports.allocate = index => { if(index===1) {throw new TypeError("allocate");} return allocate(index); };
    const records = (await executeDocuments(sample.ports, sample.plans));
    assert.deepEqual(records.map(record=>record.state), ["saved","failed","not-started"]);
    assert.equal(records[0].output,"/out/0.pdf.actual");
    assert.equal(records[1].issues[0].stage,"allocation");
    assert.deepEqual(sample.events.filter(([kind])=>kind==="remove").map(([,path])=>path),["/work/0.jpg"]);
});

for (const stage of ["recovery", "issues", "cause"]) {
    test(`failure introspection fault in ${stage} preserves validated ownership`,async ()=>{
        const error = new Error("save failed");Object.defineProperty(error,stage,{get(){throw new TypeError("getter bug");}});
        const sample=fixture(3,{mode:"separate"});const {publish} = sample.ports;
        sample.ports.publish=(path,destination)=>{if(path==="/work/1.pdf"){throw error;}return publish(path,destination);};
        const records=(await executeDocuments(sample.ports,sample.plans));
        assert.deepEqual(records.map(record=>record.state),["saved","failed","not-started"]);
        assert.equal(Object.hasOwn(records[1], "recovery"), false);
        assert.equal(sample.artifacts.get("/work/1.pdf").state, "validated");
        assert.equal(records[1].fatal, true);
        assert.deepEqual([records[1].issues.at(-1).stage,records[1].issues.at(-1).message],
            ["publication",message("publicationOriginalUnknown")]);
    });
}

test("failure reporting retains a verified recovery even if an issue becomes unreadable", async () => {
    let codeReads = 0;
    const issue = { get code() {
        codeReads += 1;
        if (codeReads === 2) { throw new Error("Issue became unreadable."); }
        return "publication";
    } };
    const error = new IssueError("save failed", { recovery: "/verified.pdf", issues: [issue] });
    const sample = fixture(2, { mode: "separate", ports: { publish: () => { throw error; } } });
    const [record, next] = await executeDocuments(sample.ports, sample.plans);
    assert.deepEqual([record.state, record.recovery, record.fatal, next.state], ["recovered", "/verified.pdf", true, "not-started"]);
    assert.equal(record.issues.at(-1).stage, "failure-reporting");
});

test("failure opening the writer is a document-wide writing failure", async () => {
    const sample = fixture(2, { mode: "separate", ports: {
        write() { throw new OperationError("Cannot open the staged PDF."); }
    } });
    const [failed, remaining] = await executeDocuments(sample.ports, sample.plans);
    assert.deepEqual(failed.issues.map(({ code, stage }) => [code, stage]), [["writer", "writing"]]);
    assert.equal(failed.issues[0].diagnostic.message, "Cannot open the staged PDF.");
    assert.equal(failed.pages, 0);
    assert.equal(remaining.state, "not-started");
    assert.ok(!sample.events.some(([action]) => action === "publish"));
});

test("cleanup after a successful append is distinct from a writer failure", async () => {
    const sample = fixture(1);
    const { remove } = sample.ports;
    sample.ports.remove = (file) => {
        if (file.endsWith(".jpg")) { throw new Error("Cannot remove the prepared raster."); }
        remove(file);
    };
    const [failed] = await executeDocuments(sample.ports, sample.plans);
    assert.equal(failed.state, "failed");
    assert.deepEqual(failed.issues.map(({ code, stage, message: detail }) => [code, stage, detail]),
        [["fault", "cleanup", "Cannot remove the prepared raster."]]);
    assert.equal(failed.fatal, true);
    assert.ok(!sample.events.some(([action]) => action === "validate"));
});

test("a failed append releases its prepared page and keeps both writer and cleanup failures", async () => {
    const sample = fixture(3);
    sample.ports.append = () => { throw new OperationError("Writer disk full."); };
    const removed = [];
    sample.ports.remove = (path) => { removed.push(path); throw new TypeError("Cleanup error."); };
    const [record] = await executeDocuments(sample.ports, sample.plans);
    assert.deepEqual([record.pages, record.issues[0].message, record.issues[0].stage, record.fatal],
        [1, "The PDF could not be written.", "writing", true]);
    assert.equal(record.issues[0].diagnostic.message, "Writer disk full.");
    assert.deepEqual(removed, ["/work/0.jpg", "/work/0.pdf"]);
    assert.equal(record.issues.filter(({ stage }) => stage === "cleanup").length, 2);
    assert.equal(sample.artifacts.get("/work/0.pdf").state, "retained");
});

test("cleanup faults after an earlier commit retain saved and failed document records",async ()=>{
    const sample=fixture(3,{mode:"separate"});const imported=sample.ports.append;
    sample.ports.append=(path,pages)=>{if(path==="/work/1.pdf"){throw new OperationError("writer failure");}imported(path,pages);};
    const {remove} = sample.ports;let current="";sample.ports.beginning=source=>{current=source.path;};
    sample.ports.remove=path=>{if(current==="/source/1.png"){throw new TypeError("cleanup fault");}remove(path);};
    const records=(await executeDocuments(sample.ports,sample.plans));
    assert.deepEqual([records.map(record=>record.state),records[0].output,records[1].issues.map(issue=>issue.stage)],[["saved","failed","not-started"],"/out/0.pdf.actual",["writing","cleanup","cleanup"]]);
});

for(const operation of ["append","validate","publish"]) {
    test(`${operation} issues are document-wide, without an invented last-source attribution`,async ()=>{
        const sample=fixture(2,{ports:{[operation]:()=>{throw new OperationError("failure");}}});
        const [record]=(await executeDocuments(sample.ports,sample.plans));
        assert.equal(Object.hasOwn(record.issues[0],"source"),false);
    });
}

test("a cancellation remains a stop even if its supplied issue has another code",async ()=>{
    const error=new UserCanceled();error.issues=[{code:"operation",stage:"preparation",message:"stop"}];
    const sample=fixture(2,{mode:"separate",ports:{prepare:()=>{throw error;}}});
    assert.deepEqual((await executeDocuments(sample.ports,sample.plans)).map(record=>record.state),["canceled","not-started"]);
});

test("failure-normalization faults before validation preserve earlier commits and the failed current source",async ()=>{
    const sample=fixture(3,{mode:"separate"});const {prepare} = sample.ports;
    const error=Object.defineProperty({},"cause",{get(){throw new TypeError("cause getter bug");}});
    sample.ports.prepare=(source,index)=>{if(source.path==="/source/1.png"){throw error;}return prepare(source,index);};
    const records=(await executeDocuments(sample.ports,sample.plans));
    assert.deepEqual(records.map(record=>record.state),["saved","failed","not-started"]);
    assert.equal(records[1].issues.at(-1).stage,"failure-reporting");
    assert.equal(Object.hasOwn(records[1],"recovery"),false);
});

test("page-only disposal failure stops later documents even when staged cleanup succeeds",async ()=>{
    const sample=fixture(3,{mode:"separate"});const {remove} = sample.ports;
    sample.ports.append=()=>{throw new OperationError("writer failed");};
    sample.ports.remove=path=>{if(path.endsWith(".jpg")){throw new Error("page unlink failed");}remove(path);};
    const records=(await executeDocuments(sample.ports,sample.plans));
    assert.deepEqual(records.map(record=>record.state),["failed","not-started","not-started"]);
    assert.equal(records[0].fatal,true);assert.equal(records[0].issues.at(-1).stage,"cleanup");
});

test("released artifacts are not disposed again after publication",async ()=>{
    const sample=fixture(1);const {remove}=sample.ports;
    sample.ports.remove=path=>{if(path.endsWith(".pdf")){throw new TypeError("unowned disposal");}remove(path);};
    const records=(await executeDocuments(sample.ports,sample.plans));
    assert.equal(runOutcome(records).state,"complete");
    assert.equal(sample.artifacts.get("/work/0.pdf").state,"released");
});

function failValidatedTransition(sample, target) {
    const {allocate}=sample.ports;
    sample.ports.allocate=index=>{
        const artifact=allocate(index);let {state} = artifact;
        Object.defineProperty(artifact,"state",{get:()=>state,set(next){if(index===target&&next==="validated"){throw new TypeError("validation transition fault");}state=next;}});
        return artifact;
    };
}

for(const mode of ["combined","separate"]) {
    test(`${mode} post-validation transition fault retains registered bytes and prior commits`,async ()=>{
        const sample=fixture(3,{mode});failValidatedTransition(sample,mode==="combined"?0:1);
        const records=(await executeDocuments(sample.ports,sample.plans));const current=records[mode==="combined"?0:1];
        assert.equal(current.state, "failed"); assert.equal(current.issues[0].message, "validation transition fault");
        assert.equal(Object.hasOwn(current, "recovery"), false);
        const retained = mode === "combined" ? "/work/0.pdf" : "/work/1.pdf";
        assert.ok(sample.owned.has(retained)); assert.equal(sample.artifacts.get(retained).state, "validating");
        if(mode==="separate"){assert.deepEqual(records.map(record=>record.state),["saved","failed","not-started"]);}
    });
}

test("registration failure after an earlier commit prevents new bytes and validation",async ()=>{
    const sample=fixture(3,{mode:"separate"});const set=sample.artifacts.set.bind(sample.artifacts);
    sample.artifacts.set=(path,artifact)=>{if(path==="/work/1.pdf"){throw new TypeError("registration fault");}return set(path,artifact);};
    const records=(await executeDocuments(sample.ports,sample.plans));
    assert.deepEqual(records.map(record=>record.state),["saved","failed","not-started"]);
    assert.equal(records[1].issues[0].stage,"allocation");assert.equal(records[1].pages,0);
    assert.equal(sample.events.filter(([kind])=>kind==="validate").length,1);
});

test("an unexpected validation fault retains an explicitly unconfirmed candidate",async ()=>{
    const sample=fixture(1,{ports:{validate(){throw new TypeError("validator fault");}}});
    const [record]=(await executeDocuments(sample.ports,sample.plans));
    assert.equal(record.state,"failed");assert.equal(Object.hasOwn(record,"recovery"),false);
    assert.match(record.issues.at(-1).message,/Validation was not confirmed.*\n\/work\/0.pdf/u);
    assert.ok(sample.owned.has("/work/0.pdf"));assert.equal(sample.artifacts.get("/work/0.pdf").state,"validating");
});

test("a malformed post-commit issue result cannot reclassify a confirmed saved document",async ()=>{
    const sample=fixture(2,{mode:"separate"});const {publish}=sample.ports;
    sample.ports.publish=(path,destination)=>{
        const result=publish(path,destination);
        Object.defineProperty(result,"issues",{get(){throw new TypeError("issue getter fault");}});return result;
    };
    const records=(await executeDocuments(sample.ports,sample.plans));
    assert.deepEqual(records.map(record=>record.state),["saved","not-started"]);
    assert.equal(records[0].output,"/out/0.pdf.actual");assert.equal(records[0].issues[0].message,"issue getter fault");
});

test("a validation failure mixing a fault with an operation issue keeps the candidate and says where it is", async () => {
    const sample = fixture(1);
    sample.ports.validate = () => { throw new IssueError("mixed", { issues: [
        { code: "operation", stage: "validation", message: "pdfcpu refused the file." },
        { code: "fault", stage: "validation", message: "Validator crashed." }] }); };
    const [record] = (await executeDocuments(sample.ports, sample.plans));
    assert.equal(record.state, "failed");
    assert.equal(sample.artifacts.get("/work/0.pdf").state, "validating");
    assert.equal(record.issues.at(-1).message, "Validation was not confirmed; the candidate PDF remains here:\n/work/0.pdf");
    assert.ok(!sample.events.some(([kind, path]) => kind === "remove" && path === "/work/0.pdf"));
});

test("a cleanup issue reported by a successful save stops later documents", async () => {
    const sample = fixture(2, {mode: "separate"});
    const {publish} = sample.ports;
    sample.ports.publish = (staged, destination) => ({ ...publish(staged, destination),
        issues: [{ code: "cleanup", stage: "cleanup", message: "Staging could not be removed." }] });
    const records = (await executeDocuments(sample.ports, sample.plans));
    assert.deepEqual(records.map((record) => record.state), ["saved", "not-started"]);
    assert.equal(records[0].fatal, true);
});

test("an ordinary allocation failure is reported once, without a reporting fault", async () => {
    const sample = fixture(2, {mode: "separate"});
    sample.ports.allocate = () => { throw new OperationError("No space for the working PDF."); };
    const records = (await executeDocuments(sample.ports, sample.plans));
    assert.deepEqual(records.map((record) => record.state), ["failed", "failed"]);
    assert.deepEqual(records[0].issues.map((issue) => [issue.code, issue.stage]), [["operation", "allocation"]]);
    assert.equal(records[0].fatal, undefined);
});

test("observer and disposal faults are attributed to their own stages", async () => {
    const sample = fixture(1);
    sample.ports.completed = () => { throw new TypeError("observer bug"); };
    sample.ports.validate = () => { throw new OperationError("invalid PDF", { evidence: "invalid-pdf" }); };
    const {remove} = sample.ports;
    sample.ports.remove = (path) => { if (path === "/work/0.pdf") { throw new OperationError("busy"); } return remove(path); };
    const [record] = (await executeDocuments(sample.ports, sample.plans));
    assert.deepEqual(record.diagnostics.map((issue) => issue.stage), ["observer"]);
    assert.deepEqual(record.issues.map((issue) => issue.stage), ["validation", "cleanup"]);
    assert.equal(record.fatal, true);
});
