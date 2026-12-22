"use strict";

const assert = require("node:assert/strict");
const { execFileSync, spawnSync } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const { pngFixtures } = require("../../integration/lib/png-fixtures.cjs");
const { parseReceipt } = require("../../integration/lib/receipt.cjs");

const WINDOWS = process.platform === "win32";
const CLI = path.resolve(process.env.IFTP_TEST_CLI ?? path.resolve(__dirname, "../../../dist/Image-Files-to-PDF.cjs"));
const PRELOAD = path.resolve(__dirname, "../faults/source-observation.cjs");

function fixture(context, names) {
    // Match the native spelling the CLI uses when resolving the fixture inputs.
    const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "iftp-source-observation-")));
    context.after(() => fs.rmSync(root, { recursive: true, force: true }));
    const images = path.join(root, "images");
    const home = path.join(root, "home");
    for (const directory of [images, home]) { fs.mkdirSync(directory); }
    // A configured but absent Downloads directory exercises durable recovery.
    fs.writeFileSync(path.join(home, "user-dirs.dirs"), `XDG_DOWNLOAD_DIR="${home}/absent-downloads"\n`);
    const inputs = names.map((name) => path.join(images, `${name}.png`));
    for (const file of inputs) { fs.writeFileSync(file, pngFixtures().still); }
    const request = path.join(root, "request.json");
    const specification = {
        schemaVersion: 2, contract: "image-files-to-pdf/request/destination", inputs, order: "given",
        destination: { kind: "beside-sources", mode: "separate" }
    };
    const run = (phase, { allowPartial = true, index = 0, errno, deny, handle, primary, closeFails, crossDevice } = {}) => {
        fs.writeFileSync(request, JSON.stringify({ ...specification, allowPartial }));
        const preload = phase || handle ? ["--require", PRELOAD] : [];
        const env = { ...process.env, HOME: home, USERPROFILE: home, XDG_CONFIG_HOME: home,
            LOCALAPPDATA: home, XDG_STATE_HOME: path.join(root, "state"), IFTP_TEST_SOURCE: inputs[index], IFTP_TEST_SOURCE_PHASE: phase,
            IFTP_TEST_SOURCE_ERRNO: errno, IFTP_TEST_PUBLICATION_DENIED: deny ? path.join(images, `${deny}.pdf`) : undefined,
            IFTP_TEST_HANDLE: handle, IFTP_TEST_HANDLE_PRIMARY: primary, IFTP_TEST_HANDLE_CLOSE_FAILS: closeFails ? "1" : undefined,
            IFTP_TEST_PUBLICATION_CROSS_DEVICE: crossDevice ? path.join(images, `${crossDevice}.pdf`) : undefined };
        const child = spawnSync(process.execPath, [...preload, CLI, "machine", "convert", "--request", request], {
            cwd: root, env, encoding: "utf8", timeout: 30000
        });
        assert.ifError(child.error);
        assert.equal(child.stderr, "");
        return { status: child.status, receipt: parseReceipt(child.stdout) };
    };
    return { inputs, images, run };
}

function outputs(images) { return fs.readdirSync(images).filter((file) => file.endsWith(".pdf")).sort(); }
const states = (receipt) => receipt.documents.map(({ state }) => state);
const fault = (phase) => `Injected ${phase} observation failure.`;

for (const allowPartial of [false, true]) {
    test(`a busy source is a recoverable refusal at inspection and capture with allowPartial=${allowPartial}`, (context) => {
        const { run, images } = fixture(context, ["a", "b"]);
        const options = { errno: "EBUSY", allowPartial };
        const inspection = run("inspection", options);
        assert.equal(inspection.status, 1);
        assert.deepEqual(inspection.receipt.rejected.map(({ code }) => code), ["in-use"], JSON.stringify(inspection.receipt.issues));
        assert.match(inspection.receipt.rejected[0].reason, /in use by another program/u);
        assert.deepEqual(states(inspection.receipt), allowPartial ? ["saved"] : []);
        if (allowPartial) { fs.unlinkSync(path.join(images, "b.pdf")); }
        const capture = run("capture-open", options);
        assert.equal(capture.status, 1);
        assert.deepEqual(states(capture.receipt), ["failed", "saved"]);
        assert.deepEqual(capture.receipt.documents[0].issues.map(({ code, stage }) => [code, stage]), [["in-use", "capture"]]);
        assert.deepEqual(outputs(images), ["b.pdf"]);
    });
}

for (const phase of ["access", "admission", "inspection"]) {
    test(`an unexpected ${phase} fault stops separate conversion before publication`, { skip: WINDOWS }, (context) => {
        const { run, images } = fixture(context, ["a", "b"]);
        const { status, receipt } = run(phase);
        assert.equal(status, 1);
        assert.deepEqual(receipt.rejected, []);
        assert.deepEqual(receipt.documents, []);
        assert.deepEqual(receipt.issues.map(({ code, message }) => [code, message]), [["fault", fault(phase)]]);
        assert.deepEqual(outputs(images), []);
    });
}

for (const [phase, errno, code] of [["access", "EACCES", "unreadable"], ["admission", "ENOENT", "missing"], ["access", "ENOENT", "missing"], ["admission", "ELOOP", "changed"],
    ["access", "ELOOP", "changed"], ["access", "ENOTDIR", "changed"], ["admission", "ENOTDIR", "changed"], ["inspection", "ENOENT", "missing"],
    ["inspection", "EIO", "unexaminable"]]) {
    test(`an ordinary ${phase} refusal allows the other image under partial conversion`, { skip: WINDOWS }, (context) => {
        const { run, images, inputs } = fixture(context, ["a", "b"]);
        const { status, receipt } = run(phase, { errno });
        assert.equal(status, 1);
        assert.deepEqual(receipt.rejected.map(({ path: file, code: reason }) => [file, reason]), [[inputs[0], code]]);
        assert.deepEqual(states(receipt), ["saved"]);
        assert.deepEqual(outputs(images), ["b.pdf"]);
    });
}

test("a missing capture leaves the next document eligible and an unexpected fault stops it", { skip: WINDOWS }, (context) => {
    const { run, images } = fixture(context, ["a", "b"]);
    const { status, receipt } = run("capture", { errno: "ENOENT" });
    assert.equal(status, 1);
    assert.deepEqual(states(receipt), ["failed", "saved"]);
    assert.deepEqual(receipt.documents[0].issues.map(({ code, stage, diagnostic }) => [code, stage, diagnostic.message]),
        [["missing", "capture", fault("capture")]]);
    assert.deepEqual(outputs(images), ["b.pdf"]);
    fs.unlinkSync(path.join(images, "b.pdf"));
    const fatal = run("capture");
    assert.equal(fatal.status, 1);
    assert.deepEqual(states(fatal.receipt), ["failed", "not-started"]);
    assert.deepEqual(fatal.receipt.documents[0].issues.map(({ code, message }) => [code, message]), [["fault", fault("capture")]]);
    assert.deepEqual(outputs(images), []);
});

function withoutExpectedCloseFailure(receipt, handle) {
    const [{ issues }] = receipt.documents;
    const message = `Injected ${handle} close failure.`;
    if (handle === "input") {
        assert.ok(issues.some((issue) => issue.code === "cleanup" && issue.stage === "cleanup" && issue.message === message));
    } else {
        const aggregated = receipt.diagnostics.filter(({ kind }) => kind === "workspace-cleanup");
        assert.equal(aggregated.length, 1);
        assert.ok(aggregated[0].problems.some((problem) => problem.message === message && problem.path.endsWith("/input-0")));
        assert.ok(issues.every(({ code }) => code !== "cleanup"));
    }
    return issues.filter(({ code }) => code !== "cleanup");
}

for (const handle of ["input", "output"]) {
    test(`the ${handle} close failure preserves the primary fault and stops separate work`, { skip: WINDOWS }, (context) => {
        const { run, images } = fixture(context, ["a", "b"]);
        const primaryOnly = run(undefined, { handle, primary: "fault" });
        assert.equal(primaryOnly.status, 1);
        assert.deepEqual(states(primaryOnly.receipt), ["failed", "not-started"]);
        const first = primaryOnly.receipt.documents[0].issues;
        assert.deepEqual(first.map(({ code, message }) => [code, message]), [["fault", `Injected ${handle} work fault.`]]);
        const paired = run(undefined, { handle, primary: "fault", closeFails: true });
        assert.equal(paired.status, 1);
        assert.deepEqual(states(paired.receipt), ["failed", "not-started"]);
        assert.deepEqual(withoutExpectedCloseFailure(paired.receipt, handle).map(({ code, stage, message }) => [code, stage, message]),
            [["fault", "preparation", `Injected ${handle} work fault.`]]);
        assert.deepEqual(outputs(images), []);
    });

    test(`the ${handle} close failure is fatal on its own and preserves Stop during capture`, { skip: WINDOWS }, (context) => {
        const { run, images } = fixture(context, ["a", "b"]);
        const closeOnly = run(undefined, { handle, closeFails: true });
        assert.equal(closeOnly.status, 1);
        assert.deepEqual(states(closeOnly.receipt), ["failed", "not-started"]);
        assert.deepEqual(withoutExpectedCloseFailure(closeOnly.receipt, handle), []);
        const canceled = run(undefined, { handle, primary: "stop", closeFails: true });
        assert.equal(canceled.status, 1);
        assert.equal(canceled.receipt.state, "canceled");
        assert.deepEqual(states(canceled.receipt), ["canceled", "not-started"]);
        assert.deepEqual(withoutExpectedCloseFailure(canceled.receipt, handle).map(({ code }) => code), ["canceled"]);
        assert.deepEqual(outputs(images), []);
    });
}

test("a failed inspection close prevents an ordinary image I/O failure becoming a partial refusal", { skip: WINDOWS }, (context) => {
    const { run, images } = fixture(context, ["a", "b"]);
    const { status, receipt } = run(undefined, { handle: "inspect", primary: "ordinary", closeFails: true });
    assert.equal(status, 1);
    assert.deepEqual(receipt.rejected, []);
    assert.deepEqual(receipt.documents, []);
    assert.deepEqual(receipt.issues.map(({ code, stage, message }) => [code, stage, message]),
        [["operation", "inspection", "Injected inspect I/O failure."], ["cleanup", "cleanup", "Injected inspect close failure."]]);
    assert.deepEqual(outputs(images), []);
});

test("a destination-copy fault with a failed close keeps its verified private original and stops later work", {
    skip: WINDOWS
}, (context) => {
    const { run, images } = fixture(context, ["a", "b"]);
    const { status, receipt } = run(undefined, { handle: "staging", primary: "fault", closeFails: true, crossDevice: "a" });
    assert.equal(status, 1);
    assert.deepEqual(states(receipt), ["recovered", "not-started"]);
    const [recovered] = receipt.documents;
    assert.equal(recovered.issues[0].code, "fault");
    assert.equal(recovered.issues[0].diagnostic.message, "Injected staging work fault.");
    assert.equal(recovered.issues[1].code, "cleanup");
    assert.equal(recovered.issues[1].message, "Injected staging close failure.");
    execFileSync("qpdf", ["--check", recovered.recovery], { stdio: "pipe" });
    assert.deepEqual(outputs(images), []);
});

test("a capture fault stops later publication and preserves confirmed outputs and recovery", { skip: WINDOWS }, (context) => {
    const { run, images, inputs } = fixture(context, ["a", "b", "c", "d"]);
    const normal = run();
    assert.equal(normal.status, 0);
    assert.deepEqual(states(normal.receipt), ["saved", "saved", "saved", "saved"]);
    for (const file of outputs(images)) { fs.unlinkSync(path.join(images, file)); }
    const { status, receipt } = run("capture", { index: 2, deny: "b" });
    assert.equal(status, 1);
    assert.deepEqual(states(receipt), ["saved", "recovered", "failed", "not-started"]);
    const [saved, recovered, failed] = receipt.documents;
    assert.equal(saved.output, path.join(images, "a.pdf"));
    assert.deepEqual(recovered.issues.map(({ code, stage, diagnostic }) => [code, stage, diagnostic.message]),
        [["publication", "publication", "Injected publication permission failure."]]);
    assert.deepEqual(failed.issues.map(({ code, stage, source, message }) => [code, stage, source, message]),
        [["fault", "preparation", inputs[2], fault("capture")]]);
    for (const file of [saved.output, recovered.recovery]) { execFileSync("qpdf", ["--check", file], { stdio: "pipe" }); }
    assert.deepEqual(outputs(images), ["a.pdf"]);
});
