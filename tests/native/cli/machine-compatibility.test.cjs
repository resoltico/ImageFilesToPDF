"use strict";

const assert = require("node:assert/strict");
const { execFileSync, spawnSync } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const Ajv = require("ajv/dist/2020");
const fixture = (name) => JSON.parse(fs.readFileSync(path.join(__dirname, "../../integration/fixtures/machine-interim", name), "utf8"));
const oldRequest = fixture("exact.request.json");
const oldResult = fixture("exact.result.json");
const oldRequestSchema = fixture("request.schema.json");
const oldResultSchema = fixture("result.schema.json");
const beforeFieldFixes = fixture("destination-result.json");

const cli = path.resolve(process.env.IFTP_TEST_CLI ?? "dist/Image-Files-to-PDF.cjs");
const REQUEST_ID = "image-files-to-pdf/request/destination";
const RESULT_ID = "image-files-to-pdf/result/destination";

function workArea(testContext) {
    const folder = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "iftp-machine-compat-")));
    testContext.after(() => fs.rmSync(folder, { recursive: true, force: true }));
    execFileSync("vips", ["black", path.join(folder, "source.png"), "12", "8", "--bands=3"]);
    return folder;
}

function requestCli(folder, operation, input) {
    const result = spawnSync(process.execPath, [cli, "machine", operation, "--request", "-"],
        { cwd: folder, input: JSON.stringify(input), encoding: "utf8", timeout: 30000 });
    assert.ifError(result.error);
    assert.equal(result.stderr, "");
    return { status: result.status, receipt: JSON.parse(result.stdout) };
}

function schemas(name, interim) {
    const current = JSON.parse(execFileSync(process.execPath, [cli, "machine", "schema", name], { encoding: "utf8" }));
    const ajv = new Ajv();
    return { accept: ajv.compile(current), acceptInterim: ajv.compile(interim) };
}

test("correct numeric request versions with missing or wrong identity fail before an output can be written", (context) => {
    const folder = workArea(context);
    const { accept, acceptInterim } = schemas("request", oldRequestSchema);
    const current = { ...oldRequest, contract: REQUEST_ID };
    assert.equal(acceptInterim(oldRequest), true);
    assert.equal(acceptInterim(current), false);
    assert.equal(accept(current), true);
    for (const request of [oldRequest, { ...oldRequest, contract: null }, { ...oldRequest, contract: "image-files-to-pdf/request/2" }, { ...oldRequest, contract: RESULT_ID }]) {
        assert.equal(accept(request), false);
        for (const operation of ["plan", "convert"]) {
            const { status, receipt } = requestCli(folder, operation, request);
            assert.equal(status, 2);
            assert.equal(receipt.state, "invalid-request");
            assert.equal(receipt.issues[0].code, "request-contract");
        }
        assert.deepEqual(fs.readdirSync(folder), ["source.png"]);
    }
});

test("the system emits result v4 and rejects v3 and interim result records", (context) => {
    const folder = workArea(context);
    const { accept, acceptInterim } = schemas("result", oldResultSchema);
    const converted = requestCli(folder, "convert", { ...oldRequest, contract: REQUEST_ID });
    assert.equal(converted.status, 0);
    const { receipt } = converted;
    assert.equal(receipt.schemaVersion, 4);
    assert.equal(receipt.contract, RESULT_ID);
    assert.equal(accept(receipt), true);
    assert.equal(acceptInterim(oldResult), true);
    assert.equal(acceptInterim(receipt), false);
    assert.equal(accept(oldResult), false);
    assert.equal(beforeFieldFixes.schemaVersion, 3);
    assert.equal(beforeFieldFixes.contract, receipt.contract);
    assert.equal(accept(beforeFieldFixes), false);
    assert.equal(accept({ ...receipt, schemaVersion: 3 }), false);
    assert.equal(accept({ ...receipt, destination: null }), false);
    assert.equal(accept({ ...receipt, contract: oldResult.contract }), false);
    assert.equal(accept({ ...receipt, contract: undefined }), false);
    assert.deepEqual(receipt.documents[0].target, { kind: "exact-file", path: receipt.destination.path });
    assert.equal(receipt.documents[0].embeddedSourceMetadata, 0);
});
