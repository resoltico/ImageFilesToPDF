"use strict";
const { inspectModule } = require("../ports/inspect-module.cjs");
const test = require("node:test");
const assert = require("node:assert/strict");
const { executeDocuments } = require("../../../src/application/documents.js");
const { OperationError, UserCanceled, IssueError } = require("../../../src/core/errors.js");
const { documentPlan } = require("../../../src/core/document-plan.js");
const { runOutcome } = require("../../../src/core/outcomes.js");
const {fixture}=require("./fixture-documents.cjs");

test("plan groups ordered sources and chooses per-source destinations", () => {
    const combined = fixture(2);
    assert.equal(combined.plans.length, 1);
    assert.deepEqual(combined.plans[0].sources.map((source) => source.path), ["/source/0.png", "/source/1.png"]);
    const separate = fixture(2, { mode: "separate" });
    assert.deepEqual(separate.plans.map((plan) => plan.target.path), ["/out/0.pdf", "/out/1.pdf"]);
    assert.deepEqual(documentPlan({ mode: "combined" }, [], "stamp"), []);
});

test("the ordered writer closes before independent validation and publication", async () => {
    const sample = fixture(35);
    const [record] = await executeDocuments(sample.ports, sample.plans);
    assert.equal(record.state, "saved");
    assert.equal(record.pages, 35);
    assert.deepEqual(sample.events.filter(([kind]) => kind === "append").map(([, page]) => page),
        Array.from({ length: 35 }, (unused, index) => `/work/${index}.jpg`));
    const actions = sample.events.map(([kind]) => kind);
    assert.ok(actions.indexOf("closed") < actions.indexOf("validate"));
    assert.ok(actions.indexOf("validate") < actions.indexOf("publish"));
    assert.equal(sample.owned.size, 0);
});

test("confirmed documents carry their publication diagnostics", async () => {
    const sample = fixture(1);
    const { publish } = sample.ports;
    const diagnostics = [{ kind: "publication-strategy", strategy: "exclusive-create" }];
    sample.ports.publish = (file, path, options) => ({ ...publish(file, path, options), diagnostics });
    const [record] = await executeDocuments(sample.ports, sample.plans);
    assert.equal(record.state, "saved");
    assert.deepEqual(record.diagnostics, diagnostics);
});

test("verified page facts follow publication or same-run recovery, never a failed save", async () => {
    const pageFacts = [{ sourceIndex: 0, width: 64, height: 48 }];
    for (const result of ["saved", "recovered", "failed"]) {
        const sample = fixture(1);
        sample.ports.validate = () => ({ pageFacts });
        if (result !== "saved") {
            sample.ports.publish = () => {
                throw new IssueError("Save failed.", { recovery: result === "recovered" ? "/Downloads/verified.pdf" : null });
            };
        }
        const [record] = await executeDocuments(sample.ports, sample.plans);
        assert.equal(record.state, result);
        assert.deepEqual(record.pageFacts, result === "failed" ? undefined : pageFacts);
    }
});

test("a combined source failure cannot publish a surviving subset", async () => {
    const sample = fixture(3, { fail: 1 });
    const [result] = (await executeDocuments(sample.ports, sample.plans));
    assert.equal(result.state, "failed");
    assert.equal(result.pages, 1);
    assert.ok(!sample.events.some(([kind]) => kind === "publish"));
    assert.equal(sample.owned.size, 0);
});

test("separate source failures continue other documents", async () => {
    const sample = fixture(3, { mode: "separate" });
    const {prepare} = sample.ports;
    sample.ports.prepare = (source, index) => { if (source.path === "/source/1.png") { throw new OperationError("damage"); } return prepare(source, index); };
    assert.deepEqual((await executeDocuments(sample.ports, sample.plans)).map((record) => record.state), ["saved", "failed", "saved"]);
});

test("a failed publication cannot turn an unconfirmed candidate into an output", async () => {
    const sample = fixture(1, { ports: { publish: () => ({ state: "failed", path: "/out/candidate.pdf",
        issues: [{ code: "output-exists", stage: "publication" }] }) } });
    sample.ports.validate = () => ({ pageFacts: [{ sourceIndex: 0, width: 64, height: 48 }] });
    const [result] = await executeDocuments(sample.ports, sample.plans);
    assert.equal(result.state, "failed");
    assert.equal(Object.hasOwn(result, "output"), false);
    assert.equal(Object.hasOwn(result, "pageFacts"), false);
});

for (const operation of ["beginning", "prepare", "append", "validate"]) {
    test(`${operation} stop removes only disposable work`, async () => {
        const sample = fixture(2, { mode: "separate", ports: { [operation]: () => { throw new UserCanceled(); } } });
        const records = (await executeDocuments(sample.ports, sample.plans));
        assert.deepEqual(records.map((record) => record.state), ["canceled", "not-started"]);
        assert.equal(runOutcome(records).state, "canceled");
        assert.equal(sample.owned.size, 0);
    });
}

for (const operation of ["append", "validate"]) {
    test(`${operation} failure never publishes`, async () => {
        const sample = fixture(1, { ports: { [operation]: () => { throw new OperationError("backend"); } } });
        assert.equal((await executeDocuments(sample.ports, sample.plans))[0].state, "failed");
        assert.equal(sample.owned.size, operation === "validate" ? 1 : 0);
    });
}

test("validated PDFs survive publication faults and carry structured recovery", async () => {
    const error = new Error("save failed"); error.recovery = "/recovery/kept.pdf";
    const sample = fixture(2, { ports: { publish: () => { throw error; } } });
    const [result] = (await executeDocuments(sample.ports, sample.plans));
    assert.equal(result.state, "recovered");
    assert.equal(result.recovery, "/recovery/kept.pdf");
    assert.ok(!sample.events.some(([kind, path]) => kind === "remove" && path.endsWith(".pdf")));
});

test("unknown faults retain validated workspace without advertising a recovery and stop subsequent documents", async () => {
    const sample = fixture(2, { mode: "separate", ports: { publish: () => { throw new TypeError("bug"); } } });
    const records = (await executeDocuments(sample.ports, sample.plans));
    assert.equal(records[0].state, "failed");
    assert.equal(Object.hasOwn(records[0], "recovery"), false);
    assert.equal(sample.artifacts.get("/work/0.pdf").state, "validated");
    assert.ok(!sample.events.some(([kind, file]) => kind === "remove" && file === "/work/0.pdf"));
    assert.equal(records[0].issues[0].code, "fault");
    assert.equal(records[1].state, "not-started");
});

test("a saved result survives a faulted observer", async () => {
    const sample = fixture(1, { ports: { completed: () => { throw new Error("observer"); } } });
    const [result] = (await executeDocuments(sample.ports, sample.plans));
    assert.equal(result.state, "saved");
    assert.equal(runOutcome([result]).state, "complete");
    assert.ok(result.diagnostics.length > 0);
});

test("empty plan has no writes and produces an incomplete run", async () => {
    const sample = fixture(0);
    assert.deepEqual((await executeDocuments(sample.ports, sample.plans)), []);
    assert.equal(runOutcome([]).state, "incomplete");
});

test("a failed append releases its prepared page", async () => {
    const sample=fixture(33,{ports:{append:()=>{throw new OperationError("disk full");}}});
    const [record]=(await executeDocuments(sample.ports,sample.plans));
    assert.equal(record.state,"failed");
    assert.equal(record.issues[0].stage,"writing");
    assert.equal(sample.owned.size,0);
});

test("source mappings, ordered page arguments and semantic failure stages are retained",async ()=>{
    const sample=fixture(3);const records=(await executeDocuments(sample.ports,sample.plans));
    assert.deepEqual(records,[{state:"saved",sources:["/source/0.png","/source/1.png","/source/2.png"],pages:3,issues:[],target:{kind:"automatic",path:"/out/Images 2026-10-29 at 12.34.56.pdf"},embeddedSourceMetadata:0,output:"/out/Images 2026-10-29 at 12.34.56.pdf.actual"}]);
    assert.deepEqual(sample.events.filter(([kind])=>kind==="append").map(([,page])=>page),["/work/0.jpg","/work/1.jpg","/work/2.jpg"]);
    for(const stage of ["validate","publish"]) {
        const failed=fixture(1,{ports:{[stage]:()=>{throw new OperationError("refused");}}});
        const [record]=(await executeDocuments(failed.ports,failed.plans));
        assert.equal(record.issues[0].stage,stage==="validate"?"validation":"publication");
    }
});

test("fault mixtures and recovered cancellation stop subsequent work without losing source mappings",async ()=>{
    for(const code of ["fault","canceled"]) {
        const error=new IssueError("failure",{recovery:"/private/verified.pdf",issues:[{code:"operation"},{code}]});
        const sample=fixture(2,{mode:"separate",ports:{publish:()=>{throw error;}}});
        const records=(await executeDocuments(sample.ports,sample.plans));
        assert.equal(records[0].state,"recovered");
        assert.equal(Boolean(records[0].fatal),code==="fault");
        assert.equal(records[0].recovery, "/private/verified.pdf");
        assert.deepEqual(records[1],{state:"not-started",sources:["/source/1.png"],target:{kind:"automatic",path:"/out/1.pdf"},embeddedSourceMetadata:0,pages:0,issues:[]});
    }
});

test("an empty defensive document cannot issue an empty page append",async ()=>{
    const {executeDocument}=inspectModule(require.resolve("../../../src/application/documents.js"), ["executeDocument"]);
    const sample=fixture(0,{ports:{validate:()=>{throw new OperationError("empty document");}}});
    const result=(await executeDocument(sample.ports,{sources:[],target:{kind:"automatic",path:"/out.pdf"}},0));
    assert.equal(result.state,"failed");
    assert.ok(!sample.events.some(([kind])=>kind==="append"));
});

test("a combined source failure names the responsible original input",async ()=>{
    const sample=fixture(3,{fail:1});const [result]=(await executeDocuments(sample.ports,sample.plans));
    assert.deepEqual(result.sources,["/source/0.png","/source/1.png","/source/2.png"]);
    assert.equal(result.issues[0].source,"/source/1.png");
    assert.equal(result.issues[0].stage,"preparation");
});

test("malformed issue arrays cannot discard earlier confirmed outputs",async ()=>{
    const sample=fixture(3,{mode:"separate"});const {publish} = sample.ports;
    sample.ports.publish=(staged,path)=>{if(path.endsWith("/1.pdf")){const error=new Error("bug");error.issues=[null];throw error;}return publish(staged,path);};
    const result=(await executeDocuments(sample.ports,sample.plans));
    assert.deepEqual(result.map((record)=>record.state),["saved","failed","not-started"]);
    assert.equal(result[1].issues[0].code,"fault");assert.equal(result[0].output,"/out/0.pdf.actual");
});


test("finalization failure leaves a disposable candidate and prevents validation", async () => {
    const sample = fixture(1);
    const { write } = sample.ports;
    sample.ports.write = async (...args) => {
        await write(...args);
        throw new OperationError("Finalization failed.");
    };
    const [record] = await executeDocuments(sample.ports, sample.plans);
    assert.equal(record.state, "failed");
    assert.equal(record.issues[0].stage, "writing");
    assert.equal(sample.artifacts.get("/work/0.pdf").state, "building");
    assert.ok(!sample.events.some(([kind]) => kind === "validate"));
    assert.equal(sample.owned.size, 0);
});

test("retain is established before validation and a retention failure prevents validation", async () => {
    const sample = fixture(1);
    (await executeDocuments(sample.ports, sample.plans));
    const kinds = sample.events.map(([kind]) => kind);
    assert.ok(kinds.indexOf("retain") < kinds.indexOf("validate"));
    const failed = fixture(1, { ports: { retain() { throw new OperationError("retain write failed"); } } });
    const [record] = (await executeDocuments(failed.ports, failed.plans));
    assert.equal(record.state, "failed");
    assert.equal(failed.artifacts.get("/work/0.pdf").state, "building");
    assert.ok(!failed.events.some(([kind]) => kind === "validate"));
});


test("explicitly unavailable recovery never invents the registered artifact as a recovered path", async () => {
    for (const code of ["fault", "publication"]) {
        const error = new IssueError("Original no longer verified.", { recovery: null, issues: [{ code, stage: "publication", message: "Original no longer verified." }] });
        const sample = fixture(2, { mode: "separate", ports: { publish: () => { throw error; } } });
        const records = (await executeDocuments(sample.ports, sample.plans));
        assert.equal(records[0].state, "failed"); assert.equal(records[0].fatal, true);
        assert.equal(Object.hasOwn(records[0], "recovery"), false);
        assert.deepEqual(records[0].issues.map(({ message }) => message), ["Original no longer verified."]);
        assert.equal(records[1].state, "not-started");
        assert.equal(sample.artifacts.get("/work/0.pdf").state, "validated");
        assert.equal(sample.events.some(([kind, path]) => kind === "remove" && path.endsWith(".pdf")), false, "retained ownership is not deletion authority");
    }
});


test("inherited recovery is never accepted as publication authority", async () => {
    const prototype = new Error("Unclassified publication failure."); prototype.recovery = "/inherited.pdf";
    const sample = fixture(1, { ports: { publish: () => { throw Object.create(prototype); } } });
    const [result] = (await executeDocuments(sample.ports, sample.plans));
    assert.equal(result.state, "failed");
    assert.equal(Object.hasOwn(result, "recovery"), false);
    assert.ok(result.issues.some(({ message: detail }) => /no trustworthy recovery path/u.test(detail)));
});

test("source work runs in bounded waves while encoding and writer handoff stay ordered", async () => {
    const { setImmediate } = require("node:timers/promises");
    const active = { count: 0, peak: 0 };
    const closed = [], encoded = [], inspected = [];
    const sample = fixture(7, {
        parallelism: 3,
        ports: {
            inspect(captures) {
                assert.equal(active.count, 0, "metadata waits until every started capture has settled");
                inspected.push(captures);
                return captures;
            },
            capture(source) {
                active.count += 1;
                active.peak = Math.max(active.peak, active.count);
                return {
                    ready: setImmediate().then(() => { active.count -= 1; return source.path; }),
                    close: () => closed.push(source.path)
                };
            }
        }
    });
    const { prepare } = sample.ports;
    sample.ports.prepare = (source, index, unused, observed) => {
        assert.equal(active.count, 0, "the wave has settled before encoding");
        assert.deepEqual(observed, { capture: source.path, facts: source.path });
        encoded.push(index);
        return prepare(source, index);
    };
    const [record] = await executeDocuments(sample.ports, sample.plans);
    assert.equal(active.peak, 3);
    assert.deepEqual(encoded, [0, 1, 2, 3, 4, 5, 6]);
    assert.deepEqual(inspected, [record.sources.slice(0, 3), record.sources.slice(3, 6), record.sources.slice(6)]);
    assert.deepEqual(closed, record.sources);
    assert.equal(record.state, "saved");
    assert.equal(record.pages, 7);
});

test("capture byte and worker budgets independently partition inspection groups", async () => {
    const groups = [];
    const sample = fixture(4, { parallelism: 4, ports: {
        capture: (source) => ({ ready: Promise.resolve(source.path), close: () => undefined }),
        inspect(captures) { groups.push(captures); return captures; }
    } });
    const [plan] = sample.plans;
    for (const [index, bytes] of [40, 40, 70, 1].entries()) {
        plan.sources[index].admission = { size: String(bytes * 1024 * 1024) };
    }
    const [record] = await executeDocuments(sample.ports, sample.plans);
    assert.equal(record.state, "saved");
    assert.deepEqual(groups, record.sources.map((path) => [path]));
});

test("a capture close failure prevents publication and preserves the primary preparation issue", async () => {
    for (const fail of [false, true]) {
        const sample = fixture(2, { parallelism: 2, ports: {
            capture: (source, index) => ({
                ready: fail && index === 1 ? Promise.reject(new OperationError("Capture failed.")) : Promise.resolve(source),
                close() { if (index === 0) { throw new OperationError("Close failed."); } }
            })
        } });
        const [record] = await executeDocuments(sample.ports, sample.plans);
        assert.equal(record.state, "failed");
        assert.equal(record.fatal, true);
        assert.ok(record.issues.some(({ code, message }) => code === "cleanup" && message === "Close failed."));
        assert.equal(record.issues.some(({ message }) => message === "Capture failed."), fail);
        assert.ok(!sample.events.some(([action]) => action === "publish"));
    }
});

test("mandatory cleanup after an ordinary capture refusal prevents inspection and later work", async () => {
    const issues = [{ code: "operation", message: "Input read failed." }, { code: "cleanup", message: "Input close failed." }];
    const sample = fixture(2, { mode: "separate", ports: {
        capture: () => ({ ready: Promise.reject(new IssueError("Input read failed.", { issues })), close() { return undefined; } }),
        inspect() { assert.fail("Capture cleanup has failed."); }
    } });
    const [first, second] = await executeDocuments(sample.ports, sample.plans);
    assert.deepEqual(first.issues.map(({ code, message }) => [code, message]), issues.map(({ code, message }) => [code, message]));
    assert.equal(first.fatal, true);
    assert.equal(second.state, "not-started");
});

test("unstarted capture slots cannot prevent later acquired sources from being released", async () => {
    const closed = [];
    const sample = fixture(2, { parallelism: 2, ports: {
        capture(source, index) {
            if (index === 0) { throw new UserCanceled(); }
            return { ready: Promise.resolve(source), close: () => closed.push(source.path) };
        }
    } });
    const [record] = await executeDocuments(sample.ports, sample.plans);
    assert.equal(record.state, "canceled");
    assert.deepEqual(closed, ["/source/1.png"]);
    assert.equal(record.pages, 0);
});

test("a throwing recovery getter retains the artifact without turning it into a recovery path", async () => {
    const failure = new Error("Publication failed.");
    Object.defineProperty(failure, "recovery", { get() { throw new TypeError("Recovery details are unreadable."); } });
    const sample = fixture(1, { ports: { publish: () => { throw failure; } } });
    const [result] = await executeDocuments(sample.ports, sample.plans);
    assert.equal(result.state, "failed");
    assert.equal(result.fatal, true);
    assert.equal(Object.hasOwn(result, "recovery"), false);
    assert.ok(result.issues.some(({ stage }) => stage === "failure-reporting"));
    assert.equal(sample.artifacts.get("/work/0.pdf").state, "validated");
});

test("an empty publication recovery value cannot make a validated record recovered", async () => {
    const error = new IssueError("Publication failed.", { recovery: "" });
    const sample = fixture(1, { ports: { publish: () => { throw error; } } });
    const [record] = await executeDocuments(sample.ports, sample.plans);
    assert.equal(record.state, "failed");
    assert.equal(Object.hasOwn(record, "recovery"), false);
    assert.ok(record.issues.some(({ message: detail }) => /no trustworthy recovery path/u.test(detail)));
});

test("a settled exact collision has no saved path and still allows later separate PDFs", async () => {
    const sample = fixture(2, { mode: "separate" });
    const { publish } = sample.ports;
    sample.ports.publish = (file, destination) => destination === "/out/0.pdf"
        ? { state: "failed", issues: [{ code: "output-exists" }] } : publish(file, destination);
    const [refused, accepted] = await executeDocuments(sample.ports, sample.plans);
    assert.equal(refused.state, "failed");
    assert.equal(refused.output, undefined);
    assert.equal(refused.recovery, undefined);
    assert.equal(accepted.output, "/out/1.pdf.actual");
});

test("publication receives the parent's identity and exact file claim policy", async () => {
    const sample = fixture();
    const [plan] = sample.plans;
    Object.assign(plan, { exactParent: "parent identity", exactFile: true });
    const { publish } = sample.ports;
    sample.ports.publish = (file, path, options) => {
        assert.deepEqual(options, { parent: "parent identity", exactFile: true });
        return publish(file, path);
    };
    assert.equal((await executeDocuments(sample.ports, sample.plans))[0].state, "saved");
});

test("metadata counts describe confirmed PDFs and count unchanged source pages only", async () => {
    for (const [state, expected] of [["saved", 1], ["recovered", 1], ["failed", 0]]) {
        const sample = fixture(2);
        const { prepare } = sample.ports;
        sample.ports.prepare = (source, index) => ({ ...prepare(source, index), hasSourceMetadata: index === 0 });
        if (state !== "saved") {
            sample.ports.publish = () => {
                if (state === "recovered") { throw new IssueError("Recovered.", { recovery: "/Downloads/verified.pdf" }); }
                throw new Error("Unconfirmed publication.");
            };
        }
        const [result] = await executeDocuments(sample.ports, sample.plans);
        assert.equal(result.state, state);
        assert.equal(result.embeddedSourceMetadata, expected);
    }
});
