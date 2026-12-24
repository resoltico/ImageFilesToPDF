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
const REQUEST_ID = "image-files-to-pdf/request/page-layout";
const RESULT_ID = "image-files-to-pdf/result/page-evidence";
const CURRENT_REQUEST = { ...oldRequest, schemaVersion: 3, contract: REQUEST_ID };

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
    assert.equal(acceptInterim(oldRequest), true);
    assert.equal(acceptInterim(CURRENT_REQUEST), false);
    assert.equal(accept(CURRENT_REQUEST), true);
    for (const [request, code] of [[{ ...oldRequest, contract: REQUEST_ID }, "request-version"],
        [{ ...CURRENT_REQUEST, contract: "image-files-to-pdf/request/destination" }, "request-contract"],
        [{ ...CURRENT_REQUEST, contract: null }, "request-contract"],
        [{ ...CURRENT_REQUEST, contract: RESULT_ID }, "request-contract"]]) {
        assert.equal(accept(request), false);
        for (const operation of ["plan", "convert"]) {
            const { status, receipt } = requestCli(folder, operation, request);
            assert.equal(status, 2);
            assert.equal(receipt.state, "invalid-request");
            assert.equal(receipt.issues[0].code, code);
        }
        assert.deepEqual(fs.readdirSync(folder), ["source.png"]);
    }
});

test("the system emits result v4 and rejects v3 and interim result records", (context) => {
    const folder = workArea(context);
    const { accept, acceptInterim } = schemas("result", oldResultSchema);
    const converted = requestCli(folder, "convert", { ...CURRENT_REQUEST, settings: { marginPercent: "5" } });
    assert.equal(converted.status, 0);
    const { receipt } = converted;
    assert.equal(receipt.schemaVersion, 4);
    assert.equal(receipt.contract, RESULT_ID);
    assert.equal(accept(receipt), true);
    assert.equal(acceptInterim(oldResult), true);
    assert.equal(acceptInterim(receipt), false);
    assert.equal(accept(oldResult), false);
    assert.equal(beforeFieldFixes.schemaVersion, 3);
    assert.notEqual(beforeFieldFixes.contract, receipt.contract);
    assert.equal(accept(beforeFieldFixes), false);
    assert.equal(accept({ ...receipt, schemaVersion: 3 }), false);
    assert.equal(accept({ ...receipt, destination: null }), false);
    assert.equal(accept({ ...receipt, contract: oldResult.contract }), false);
    assert.equal(accept({ ...receipt, contract: "image-files-to-pdf/result/page-settings" }), false);
    assert.equal(accept({ ...receipt, contract: "image-files-to-pdf/result/verified-pages" }), false);
    assert.equal(accept({ ...receipt, contract: undefined }), false);
    assert.deepEqual(receipt.documents[0].target, { kind: "exact-file", path: receipt.destination.path });
    assert.equal(receipt.documents[0].embeddedSourceMetadata, 0);
    assert.equal(receipt.settings.marginPercent, "5");
});

test("results require the current contract even when settings are absent", (context) => {
    const folder = workArea(context);
    const { accept } = schemas("result", oldResultSchema);
    const failure = requestCli(folder, "plan", { ...CURRENT_REQUEST, schemaVersion: 2 }).receipt;
    assert.equal(failure.plan, null);
    assert.equal(accept(failure), true);
    assert.equal(accept({ ...failure, contract: beforeFieldFixes.contract }), false);
});
