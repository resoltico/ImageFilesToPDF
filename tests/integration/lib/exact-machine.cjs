"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { execFileSync } = require("node:child_process");
const Ajv = require("ajv/dist/2020");

const SETTINGS = { imageMetadata: "strip", paperSize: "A4", orientation: "Portrait", marginPercent: "0",
    resolutionLimit: 300, quality: 82, background: "#FFFFFF" };
const ENVELOPE = { schemaVersion: 4, contract: "image-files-to-pdf/result/verified-pages", toolVersion: "7.0.0", provenance: { build: "test", node: "26.15.1", tools: [] }, duplicates: [], skipped: [], rejected: [], issues: [], diagnostics: [] };
const { assertReceipt } = require("./receipt.cjs");
const { runChild, assertCompleted, failure } = require("./cli-diagnostics.cjs");

function documentCardinality(result) {
    const base = { ...ENVELOPE, state: "incomplete" };
    const source = { sources: ["photo.png"], target: { kind: "automatic", path: "annex.pdf" } };
    const document = { ...source, pages: 1, embeddedSourceMetadata: 0, issues: [] };
    const conversion = { ...base, operation: "convert", destination: { kind: "beside-sources", mode: "combined" }, settings: SETTINGS };
    for (const [state, location] of [["saved", "output"], ["recovered", "recovery"]]) {
        const record = { ...document, state, [location]: "annex.pdf" };
        const receipt = { ...conversion, state: state === "saved" ? "complete" : "incomplete" };
        assert.equal(result({ ...receipt, documents: [record] }), true);
        for (const change of [{ sources: [] }, { pages: 0 }]) {
            assert.equal(result({ ...receipt, documents: [{ ...record, ...change }] }), false);
        }
    }
    for (const state of ["canceled", "failed", "not-started"]) {
        assert.equal(result({ ...conversion, documents: [{ ...document, state, pages: 0 }] }), true);
    }
    const plan = { settings: { imageMetadata: "strip", paperSize: "A4", orientation: "Portrait", marginPercent: "0",
        resolutionLimit: 300, quality: 82, background: "#FFFFFF" },
        destination: { kind: "beside-sources", mode: "combined" } };
    const planning = { ...base, operation: "plan", state: "complete" };
    const planned = { sources: source.sources, target: { kind: "automatic", path: source.target.path, occupancy: "available" } };
    assert.equal(result({ ...planning, plan: { ...plan, documents: [planned] } }), true);
    assert.equal(result({ ...planning, plan: { ...plan, documents: [{ ...planned, sources: [] }] } }), false);
    assert.equal(result({ ...planning, plan: { ...plan, documents: [source] } }), false);
}

function installedSchemas(discover) {
    const schemas = new Ajv({ allErrors: true });
    const parsed = (name) => schemas.compile(JSON.parse(discover(name)));
    const request = parsed("request");
    const result = parsed("result");
    const file = { kind: "file", path: "annex.pdf" };
    for (const candidate of ["annex.PdF", "dir with spaces/写真.PDF", "C:\\out\\a.PDF", "dir\\.pdf",
        "file:///tmp/annex%2Epdf", "FILE://localhost/C:/A%20B.%50DF", "name%2E.pdf"]) {
        assert.equal(request({ schemaVersion: 3, contract: "image-files-to-pdf/request/page-layout", inputs: ["photo.png"], destination: { ...file, path: candidate } }), true, candidate);
    }
    for (const candidate of ["bad.txt", ".pdf", "/dir/.pdf", "annex.pdf/", "annex.pdf\\", "annex.pdf.bak", "annex.pdf\n"]) {
        assert.equal(request({ schemaVersion: 3, contract: "image-files-to-pdf/request/page-layout", inputs: ["photo.png"], destination: { ...file, path: candidate } }), false, candidate);
    }
    const directory = { kind: "directory", path: "converted" };
    const automatic = { kind: "beside-sources", mode: "combined" };
    const base = { schemaVersion: 3, contract: "image-files-to-pdf/request/page-layout", inputs: ["photo.png"] };
    for (const [destination, settings, timestamp, accepted] of [
        [file, {}, undefined, true], [directory, { mode: "separate" }, undefined, false],
        [{ ...automatic, timestamp: "20261201_010203" }, {}, undefined, true], [file, { mode: "separate" }, undefined, false],
        [directory, {}, undefined, true], [directory, { mode: "combined" }, undefined, false],
        [directory, { mode: "separate" }, "20261201_010203", false],
        [automatic, { mode: "separate" }, "20261201_010203", false], [file, {}, "20261201_010203", false]
    ]) {
        const sample = JSON.parse(JSON.stringify({ ...base, destination, settings, timestamp }));
        assert.equal(request(sample), accepted, JSON.stringify(sample));
    }
    const envelope = { ...ENVELOPE, state: "complete" };
    const conversion = { ...envelope, operation: "convert", destination: { kind: "beside-sources", mode: "combined" }, settings: SETTINGS };
    const failed = { state: "failed", sources: ["photo.png"], target: { kind: "automatic", path: "annex.pdf" }, embeddedSourceMetadata: 0, pages: 0, issues: [] };
    assert.equal(result({ ...envelope, operation: "plan", plan: null }), false);
    assert.equal(result({ ...conversion, documents: [] }), false);
    assert.equal(result({ ...conversion, documents: [failed] }), false);
    assert.equal(result({ ...envelope, state: "invalid-request", operation: "plan", plan: null }), true);
    documentCardinality(result);
    return { request, result };
}

function machineRunner(artifact, root, env) {
    const base = [artifact, "machine"];
    const { result: validate } = installedSchemas((name) => execFileSync(process.execPath, [...base, "schema", name], { encoding: "utf8" }));
    return async (operation, requestPath, attempt = "single") => {
        const result = await runChild(process.execPath, [...base, operation, "--request", requestPath], {
            cwd: root, env, timeout: 90000
        });
        const context = `exact file ${operation}, ${path.basename(requestPath)}, ${attempt}`;
        const diagnostics = { context, cwd: root, files: path.join(root, "external") };
        assertCompleted(result, diagnostics);
        try {
            assert.equal(result.stderr, "");
            const receipt = JSON.parse(result.stdout);
            assert.equal(validate(receipt), true, JSON.stringify(validate.errors));
            return { status: result.status, receipt };
        } catch (error) {
            throw new Error(failure(result, diagnostics), { cause: error });
        }
    };
}

function verifyRaceRecovery(receipt, downloads, basename, pages) {
    if (receipt.documents.length) {
        const [recovered] = receipt.documents;
        assert.equal(recovered.state, "recovered");
        assert.equal(recovered.recovery, path.join(downloads, basename));
        execFileSync("qpdf", ["--check", recovered.recovery], { stdio: "pipe" });
        assert.equal(Number(execFileSync("qpdf", ["--show-npages", recovered.recovery])), pages);
        fs.unlinkSync(recovered.recovery);
    }
    assert.deepEqual(fs.readdirSync(downloads), []);
}

async function raceTarget(machine, request, target) {
    const finished = await Promise.allSettled(["contender 1", "contender 2"].map((label) => machine("convert", request, label)));
    const problems = finished.filter(({ status }) => status === "rejected").map(({ reason }) => reason.message);
    assert.deepEqual(problems, [], problems.join("\n"));
    const attempts = finished.map(({ value }) => value);
    assert.deepEqual(attempts.map(({ status }) => status).sort(), [0, 1], JSON.stringify(attempts));
    const { receipt: winning } = attempts.find(({ status }) => status === 0);
    const { receipt: losing } = attempts.find(({ status }) => status === 1);
    assert.ok([...losing.issues, ...losing.documents.flatMap(({ issues }) => issues)].some(({ code }) => code === "output-exists"));
    assert.equal(winning.documents[0].output, target);
}

async function verifyColdRoots({ artifact, root, source, output }) {
    const rounds = 4;
    for (let index = 0; index < rounds; index += 1) {
        const state = path.join(root, `cold-state-${index}`);
        const target = path.join(output, `cold-${index}.pdf`);
        const request = path.join(root, `cold-${index}.json`);
        fs.mkdirSync(state);
        fs.writeFileSync(request, JSON.stringify({ schemaVersion: 3, contract: "image-files-to-pdf/request/page-layout", inputs: [source], destination: { kind: "file", path: target } }));
        const machine = machineRunner(artifact, root, { ...process.env, LOCALAPPDATA: state });
        await raceTarget(machine, request, target);
        execFileSync("qpdf", ["--check", target], { stdio: "pipe" });
    }
    assert.equal(fs.readdirSync(output).length, rounds + 1);
}

async function checkExactTarget(machine, { request, source, target, output }) {
    const planned = await machine("plan", request);
    assert.equal(planned.status, 0);
    assert.deepEqual(planned.receipt.plan.destination, { kind: "file", path: target });
    assert.deepEqual(planned.receipt.plan.documents, [{ sources: [source], target: { kind: "exact-file", path: target, occupancy: "available", claimHint: "unknown" } }]);
    assert.deepEqual(fs.readdirSync(output), []);
    // Exercise publication after the private workspace has been initialized.
    const initialized = await machine("convert", request);
    assert.equal(initialized.status, 0);
    assert.deepEqual(initialized.receipt.destination, planned.receipt.plan.destination);
    assert.equal(initialized.receipt.documents[0].target.path, initialized.receipt.destination.path);
    assert.equal(initialized.receipt.documents[0].output, target);
    assert.throws(() => assertReceipt({ ...initialized.receipt, destination: null }));
    fs.unlinkSync(target);
    await raceTarget(machine, request, target);
    const original = fs.readFileSync(target);
    const occupied = await machine("convert", request);
    assert.equal(occupied.status, 1, JSON.stringify(occupied.receipt.issues));
    assert.equal(occupied.receipt.issues[0].code, "output-exists");
    assert.deepEqual(occupied.receipt.documents, []);
    assert.deepEqual(fs.readFileSync(target), original);
    assert.deepEqual(fs.readdirSync(output), ["Exact annex.pdf"]);
    execFileSync("qpdf", ["--check", target], { stdio: "pipe" });
}

async function verifyExactMachine(artifact, root, source) {
    const output = path.join(root, "external");
    const state = path.join(root, "state");
    fs.mkdirSync(output);
    fs.mkdirSync(state);
    const machine = machineRunner(artifact, root, { ...process.env, HOME: state, USERPROFILE: state, XDG_STATE_HOME: state, LOCALAPPDATA: state });
    const target = path.join(output, "Exact annex.pdf");
    const request = path.join(root, "exact.json");
    const value = { schemaVersion: 3, contract: "image-files-to-pdf/request/page-layout", inputs: [source], destination: { kind: "file", path: target }, order: "given" };
    fs.writeFileSync(request, JSON.stringify(value));
    await checkExactTarget(machine, { request, source, target, output });
    fs.writeFileSync(request, JSON.stringify({ ...value, settings: { mode: "separate" } }));
    const wrongMode = await machine("plan", request);
    assert.equal(wrongMode.status, 2);
    assert.equal(wrongMode.receipt.issues[0].code, "unknown");
    if (process.platform === "win32") { await verifyColdRoots({ artifact, root, source, output }); }
}

module.exports = { verifyRaceRecovery, installedSchemas, verifyExactMachine };
