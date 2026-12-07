"use strict";
const test=require("node:test");
const assert=require("node:assert/strict");
const {runOutcome,issuesOf,documentIssues,hasFatalIssue}=require("../../../src/core/outcomes.js");
const {UserCanceled,OperationError}=require("../../../src/core/errors.js");
const saved={state:"saved",sources:["a"],pages:1,output:"/a.pdf",issues:[]};
const failed={state:"failed",sources:["b"],pages:0,issues:[]};

test("outcome defaults and refusal/failure/stop states are one canonical record",()=>{
    assert.deepEqual(runOutcome(),{state:"incomplete",documents:[],rejected:[],issues:[],diagnostics:[]});
    assert.deepEqual(runOutcome([saved]),{state:"complete",documents:[saved],rejected:[],issues:[],diagnostics:[]});
    assert.equal(runOutcome([saved,failed]).state,"incomplete");
    assert.equal(runOutcome([saved],[{path:"bad"}]).state,"incomplete");
    assert.equal(runOutcome([saved],[],[{code:"setup"}]).state,"incomplete");
});

test("cancellation is explicit and recovery never means publication",()=>{
    const recovered={state:"recovered",sources:["b"],pages:1,recovery:"/kept.pdf",issues:[{code:"canceled"},{code:"operation"}]};
    assert.equal(runOutcome([saved,recovered]).state,"canceled");
    assert.equal(runOutcome([saved,{...failed,state:"canceled"}]).state,"canceled");
    assert.equal(runOutcome([saved,{...recovered,issues:[{code:"publication"}]}]).state,"incomplete");
});

test("expected errors, stops, unknown faults and provided issues retain their diagnostic kind",()=>{
    const stop=new UserCanceled();
    assert.equal(issuesOf(stop,"inspection")[0].code,"canceled");
    assert.equal(issuesOf(new OperationError("denied"),"capture")[0].code,"operation");
    assert.equal(issuesOf(new Error("bug"),"publication")[0].code,"fault");
    assert.deepEqual(issuesOf({message:"bad"},"prepare"),[{code:"fault",stage:"prepare",params:{},message:"bad",diagnostic:{command:"",stack:""}}]);
    const issues=[{field:"resolutionLimit",code:"integer"}];
    assert.equal(issuesOf({issues},"setup"),issues);
});

test("canceled issues carry only available diagnostic fields", () => {
    const stop = new UserCanceled({ command: "native-tool", diagnostic: { detail: "Interrupted." } });
    assert.deepEqual(issuesOf(stop, "publication")[0].diagnostic, { command: "native-tool", detail: "Interrupted.", stack: stop.stack });
    const withoutStack = new UserCanceled({ stack: "" });
    assert.equal(Object.hasOwn(issuesOf(withoutStack, "publication")[0], "diagnostic"), false);
});

test("unexpected null faults and wrapped programming faults remain identifiable",()=>{
    for(const error of [null,undefined]){
        assert.deepEqual(issuesOf(error,"publication"),[{code:"fault",stage:"publication",params:{},message:"Unknown error",diagnostic:{command:"",stack:""}}]);
    }
    for(const cause of [new TypeError("bug"),new ReferenceError("bug")]){
        assert.equal(issuesOf(new OperationError("command",{cause}),"prepare")[0].code,"fault");
    }
});

test("malformed supplied issues stay software faults instead of breaking the outcome boundary",()=>{
    for(const issues of [null,{},[],[null],[{}]]){
        const error=new OperationError("invalid issues");error.issues=issues;
        assert.equal(issuesOf(error,"publication")[0].code,"fault");
    }
});

test("a handled setup stop is canceled even before a document plan exists",()=>{
    assert.equal(runOutcome([],[],[{code:"canceled",stage:"setup",message:"Stopped"}]).state,"canceled");
});

test("reporting faults retain saved documents and late cancellation invents no unfinished work",()=>{
    const {failedRun}=require("../../../src/core/outcomes.js");const outcome=runOutcome([saved]);
    const failedResult=failedRun(new TypeError("view failed"),outcome);
    assert.equal(failedResult.state,"incomplete");assert.deepEqual(failedResult.documents,[saved]);assert.equal(failedResult.issues[0].stage,"reporting");
    assert.equal(failedRun(new UserCanceled(),outcome),outcome);
});

test("saved documents with recorded failures preserve output paths but make the run incomplete",()=>{
    const record={...saved,issues:[{code:"fault",stage:"cleanup",message:"teardown failed"}]};
    const result=runOutcome([saved,record]);
    assert.equal(result.state,"incomplete");assert.equal(result.documents[1].output,"/a.pdf");
});

test("a stop that arrives after every PDF was saved does not make the run canceled", () => {
    const stop = { code: "canceled", stage: "execution", message: "User canceled." };
    assert.equal(runOutcome([saved], [], [stop]).state, "incomplete");
    assert.equal(runOutcome([saved, failed], [], [stop]).state, "canceled");
});

test("a failure before any outcome is a setup issue", () => {
    const { failedRun } = require("../../../src/core/outcomes.js");
    assert.deepEqual(failedRun(new OperationError("no vips")).issues.map((issue) => [issue.code, issue.stage]), [["operation", "setup"]]);
});

test("pre-work setup refusals and faults have the same setup-failed outcome", () => {
    const issue = { code: "operation", stage: "setup", message: "No usable vipsheader." };
    assert.equal(runOutcome([], [], [issue]).state, "setup-failed");
    assert.equal(runOutcome([saved], [], [issue]).state, "incomplete");
    assert.equal(runOutcome([], [], [{ ...issue, code: "fault" }]).state, "setup-failed");
    assert.equal(runOutcome([], [], [{ ...issue, stage: "preparation" }]).state, "incomplete");
});


test("a setup refusal does not overwrite an already requested stop", () => {
    const stopped = [{ code: "operation", stage: "setup", message: "Missing tool." }, { code: "canceled", stage: "setup", message: "User canceled." }];
    assert.equal(runOutcome([], [], stopped).state, "canceled");
    assert.equal(runOutcome([], [], [...stopped, { code: "invalid", stage: "settings" }]).state, "invalid-request");
});

test("an unreadable issue collection retains the failure stage in a catalog diagnostic", () => {
    const error = { get issues() { throw new Error("Host bridge failed to read the issue."); } };
    assert.deepEqual(issuesOf(error, "cleanup"), [{
        code: "fault", stage: "cleanup", params: {}, message: "The failure details could not be read.", messageId: "failureDetailsUnreadable"
    }]);
});

test("cancellation during settings does not make the request invalid", () => {
    assert.equal(runOutcome([], [], [{ code: "canceled", stage: "settings" }]).state, "canceled");
    assert.equal(runOutcome([], [], [{ code: "operation", stage: "capture" }]).state, "incomplete");
});

test("document stages classify their own failures and retain independent issue kinds", () => {
    const error = new OperationError("Output could not be opened.", { diagnostic: { path: "/work/output.pdf" } });
    const [writing] = documentIssues(error, "writing");
    assert.equal(writing.code, "writer");
    assert.equal(writing.diagnostic.message, "Output could not be opened.");
    assert.equal(writing.diagnostic.path, "/work/output.pdf");
    const [validation] = documentIssues(error, "validation");
    assert.equal(validation.code, "validation");
    assert.equal(validation.stage, "validation");
    assert.equal(validation.message, error.message);
    for (const stage of ["writing", "validation"]) {
        assert.equal(documentIssues(new UserCanceled(), stage)[0].code, "canceled");
    }
    assert.equal(documentIssues(new TypeError("validator bug"), "validation")[0].code, "fault");
    assert.equal(documentIssues(new TypeError("writer bug"), "writing")[0].code, "writer");
    const workspace = { code: "workspace", message: "Private workspace could not be confirmed." };
    assert.deepEqual(documentIssues({ issues: [workspace] }, "writing"), [workspace]);
    assert.deepEqual(documentIssues({ issues: [workspace] }, "validation"), [workspace]);
    assert.equal(hasFatalIssue([workspace]), true);
    assert.equal(hasFatalIssue([validation]), false);
});

test("only an incomplete receipt with the client-protocol issue declares the paired exit status", () => {
    const { isClientProtocolRefusal } = require("../../../src/core/outcomes.js");
    const issue = { code: "protocol", messageId: "clientProtocolRefused" };
    assert.equal(isClientProtocolRefusal({ state: "incomplete", issues: [issue] }), true);
    assert.equal(isClientProtocolRefusal({ state: "canceled", issues: [issue] }), false);
    assert.equal(isClientProtocolRefusal({ state: "incomplete", issues: [{ ...issue, code: "fault" }] }), false);
});
