"use strict";

const assert = require("node:assert/strict");
const { execFileSync, spawn, spawnSync } = require("node:child_process");
const { once } = require("node:events");
const { setTimeout: delay } = require("node:timers/promises");
const fs = require("node:fs");
const { parseReceipt } = require("../../integration/lib/receipt.cjs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");

const cli = process.env.IFTP_TEST_CLI ?? path.resolve(__dirname, "../../../dist/Image-Files-to-PDF.cjs");
const preload = path.resolve(__dirname, "../faults/preload.cjs");
const image = path.resolve(__dirname, "../../integration/fixtures/source-structure/baseline.jpg");
const POSIX = process.platform !== "win32";

function fixture(context) {
    const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "iftp-workspace-lifecycle-")));
    context.after(() => fs.rmSync(root, { recursive: true, force: true }));
    const home = path.join(root, "home");
    const downloads = path.join(home, "Downloads");
    const state = path.join(home, "state");
    for (const directory of [downloads, state]) { fs.mkdirSync(directory, { recursive: true }); }
    fs.writeFileSync(path.join(state, "user-dirs.dirs"), `XDG_DOWNLOAD_DIR="${downloads}"\n`);
    const witness = path.join(root, "witness");
    const workspaces = process.platform === "darwin" ? path.join(home, "Library/Application Support/Image Files to PDF/Workspaces")
        : path.join(state, "image-files-to-pdf/workspaces");
    const env = { ...process.env, HOME: home, XDG_STATE_HOME: state, XDG_CONFIG_HOME: state };
    const run = (args, { fault, final, operation = "convert", variables } = {}) => {
        const child = spawnSync(process.execPath, [...(fault ? ["--require", preload] : []), cli, operation, ...args], {
            env: { ...env, IFTP_TEST_WITNESS: witness, IFTP_TEST_FAULT: fault, IFTP_TEST_FINAL: final, ...variables },
            encoding: "utf8", timeout: 60000
        });
        assert.ifError(child.error);
        return child;
    };
    async function start(args, { fault, observed, release } = {}) {
        const child = spawn(process.execPath, [...(fault ? ["--require", preload] : []), cli, "convert", ...args], {
            env: { ...env, IFTP_TEST_FAULT: fault, IFTP_TEST_WITNESS: observed, IFTP_TEST_RELEASE: release }, timeout: 60000
        });
        let stderr = "", stdout = "";
        child.stdout.setEncoding("utf8").on("data", (chunk) => { stdout += chunk; });
        child.stderr.setEncoding("utf8").on("data", (chunk) => { stderr += chunk; });
        const [status] = await once(child, "close");
        return { status, stdout, stderr };
    }
    return { root, downloads, workspaces, witness, run, start };

}

test("Stop just before native dispatch leaves no writer marker or workspace lines", { skip: !POSIX }, (context) => {
    const { root, workspaces, witness, run } = fixture(context);
    const files = ["one.jpg", "two.jpg", "three.jpg"].map((name) => {
        const file = path.join(root, name);
        fs.copyFileSync(image, file);
        return file;
    });
    const output = path.join(root, "out.pdf");
    const result = run(["--output", output, ...files], { fault: "stop-before-writer" });
    assert.equal(result.status, 1, result.stdout + result.stderr);
    assert.equal(fs.readFileSync(witness, "utf8"), "Stop before native dispatch.\n");
    assert.match(result.stdout, /Stopped\. No PDF was created\./u);
    assert.doesNotMatch(result.stdout + result.stderr, /native writer|Workspaces\//u);
    assert.deepEqual(fs.readdirSync(workspaces), []);
    assert.ok(!fs.existsSync(output));
});

test("a later conversion reclaims verified staging and recovers the interrupted PDF", { skip: !POSIX }, (context) => {
    const { root, downloads, witness, run } = fixture(context);
    const final = path.join(root, "crash.pdf");
    const crashed = run(["--output", final, image], { fault: "crash-after-destination-staging", final });
    assert.equal(crashed.signal, "SIGKILL", crashed.stdout + crashed.stderr);
    const staging = fs.readFileSync(witness, "utf8");
    assert.ok(fs.existsSync(staging), "fault happened after the staging file opened");
    assert.ok(!fs.existsSync(final));
    const later = run(["--output", path.join(root, "new.pdf"), image]);
    assert.equal(later.status, 0, later.stdout + later.stderr);
    assert.match(later.stdout, /Recovered from an interrupted earlier run/u);
    assert.ok(!fs.existsSync(path.dirname(staging)));
    execFileSync("qpdf", ["--check", path.join(downloads, "crash.pdf")], { stdio: "pipe" });
});

async function waitForAdoption(file) {
    for (let attempt = 0; attempt < 200 && !fs.existsSync(file); attempt += 1) { await delay(50); }
    assert.ok(fs.existsSync(file), "the first conversion must hold the workspace when the second starts");
}

function verifyPendingJournal(workspaces, stage) {
    const [abandoned] = fs.readdirSync(workspaces);
    const journal = JSON.parse(fs.readFileSync(path.join(workspaces, abandoned, "retain"), "utf8"));
    const parent = fs.statSync(path.dirname(stage), { bigint: true });
    const [pending] = journal.staging;
    assert.equal(journal.staging.length, 1);
    assert.deepEqual(pending, { directory: stage, owned: "", parentIdentity: `${parent.dev}:${parent.ino}:${parent.birthtimeNs}`,
        volume: pending.volume });
    if (process.platform === "darwin") {
        assert.match(pending.volume.uuid, /^[\da-f-]{36}$/iu);
        assert.equal(pending.volume.root, false);
    }
    else { assert.equal(pending.volume, null); }
    assert.deepEqual(fs.readdirSync(stage), []);
    execFileSync("qpdf", ["--check", path.join(workspaces, abandoned, journal.file)], { stdio: "pipe" });
}

async function raceAdoption({ root, downloads, start }) {
    const observed = path.join(root, "adopted");
    const release = path.join(root, "release");
    const first = start(["--output", path.join(root, "a.pdf"), image], { fault: "pause-adoption", observed, release });
    try {
        await waitForAdoption(observed);
        const second = await start(["--output", path.join(root, "b.pdf"), image]);
        assert.equal(second.status, 0, second.stdout + second.stderr);
        assert.doesNotMatch(second.stdout, /Recovered from an interrupted earlier run/u);
        assert.deepEqual(fs.readdirSync(downloads), []);
    } finally { fs.writeFileSync(release, "continue"); }
    const result = await first;
    assert.equal(result.status, 0, result.stdout + result.stderr);
    assert.equal(result.stdout.split("Recovered from an interrupted earlier run").length, 2);
    assert.deepEqual(fs.readdirSync(downloads), ["first.pdf"]);
    return result;
}

function verifyRetainedStage({ root, downloads, workspaces, run }, stage, result) {
    const retained = /Staging entries from an interrupted run could not be safely removed\./u;
    assert.match(result.stdout, retained);
    assert.deepEqual(fs.readdirSync(stage), []);
    const replay = run(["--output", path.join(root, "later.pdf"), image]);
    assert.equal(replay.status, 0, replay.stdout + replay.stderr);
    assert.doesNotMatch(replay.stdout, /Recovered from an interrupted earlier run/u);
    assert.match(replay.stdout, retained);
    assert.deepEqual(fs.readdirSync(downloads), ["first.pdf"]);
    const [recorded] = fs.readdirSync(workspaces);
    assert.deepEqual(fs.readdirSync(path.join(workspaces, recorded)).sort(), ["owner.json", "retain"]);
    fs.rmdirSync(stage);
    assert.equal(run(["--output", path.join(root, "after-cleanup.pdf"), image]).status, 0);
    assert.deepEqual(fs.readdirSync(downloads), ["first.pdf"]);
    assert.deepEqual(fs.readdirSync(workspaces), []);
}

for (const pending of [false, true]) {
    test(pending ? "a pending staging identity does not block exclusive recovery and remains untouched" :
        "two conversions adopt one previous workspace and leave plans side-effect free", { skip: !POSIX }, async (context) => {
        const area = fixture(context);
        const { root, downloads, workspaces, witness, run } = area;
        const final = path.join(root, "first.pdf");
        const fault = pending ? "crash-after-stage-mkdir" : "crash-after-destination-staging";
        const crashed = run(["--output", final, image], { fault, final });
        assert.equal(crashed.signal, "SIGKILL", crashed.stdout + crashed.stderr);
        const witnessed = fs.readFileSync(witness, "utf8");
        const stage = pending ? witnessed : path.dirname(witnessed);
        if (pending) { verifyPendingJournal(workspaces, stage); }
        const preview = run(["--output", path.join(root, "preview.pdf"), image], { operation: "plan" });
        assert.equal(preview.status, 0, preview.stdout + preview.stderr);
        assert.ok(fs.existsSync(stage));
        assert.deepEqual(fs.readdirSync(downloads), []);
        const result = await raceAdoption(area);
        assert.equal(fs.existsSync(stage), pending);
        if (pending) { verifyRetainedStage(area, stage, result); }
    });
}

test("an interrupted candidate that fails revalidation is discarded", { skip: !POSIX }, (context) => {
    const { root, downloads, workspaces, witness, run } = fixture(context);
    const final = path.join(root, "first.pdf");
    const crashed = run(["--output", final, image], { fault: "crash-after-destination-staging", final });
    assert.equal(crashed.signal, "SIGKILL", crashed.stdout + crashed.stderr);
    const [abandoned] = fs.readdirSync(workspaces);
    fs.writeFileSync(path.join(workspaces, abandoned, "staged-0.pdf"), "invalid PDF content");
    const later = run(["--output", path.join(root, "new.pdf"), image]);
    assert.equal(later.status, 0, later.stdout + later.stderr);
    assert.doesNotMatch(later.stdout, /Recovered from an interrupted earlier run/u);
    assert.deepEqual(fs.readdirSync(downloads), []);
    assert.deepEqual(fs.readdirSync(workspaces), []);
    assert.ok(!fs.existsSync(path.dirname(fs.readFileSync(witness, "utf8"))));
});

test("a confirmed earlier save resumes staging cleanup without publishing a duplicate", { skip: !POSIX }, (context) => {
    const { root, downloads, workspaces, witness, run } = fixture(context);
    const final = path.join(root, "first.pdf");
    const result = run(["--output", final, image], { fault: "staging-cleanup-fails", final });
    assert.equal(result.status, 1, result.stdout + result.stderr);
    assert.ok(fs.existsSync(final));
    const staging = fs.readFileSync(witness, "utf8");
    assert.ok(fs.existsSync(staging));
    const later = run(["--output", path.join(root, "new.pdf"), image]);
    assert.equal(later.status, 0, later.stdout + later.stderr);
    assert.doesNotMatch(later.stdout, /Recovered from an interrupted earlier run/u);
    assert.deepEqual(fs.readdirSync(downloads), []);
    assert.deepEqual(fs.readdirSync(workspaces), []);
    assert.ok(!fs.existsSync(staging));
});

test("an interrupted workspace can hold and recover multiple verified PDFs independently", { skip: !POSIX }, (context) => {
    const { root, downloads, workspaces, run } = fixture(context);
    const album = path.join(root, "photos");
    fs.mkdirSync(album);
    fs.rmdirSync(downloads);
    for (const name of ["first.jpg", "second.jpg"]) { fs.copyFileSync(image, path.join(album, name)); }
    const before = run(["--beside-sources", "--mode", "separate", album], {
        fault: "refuse-destination", final: `${album}/`
    });
    assert.equal(before.status, 1, before.stdout + before.stderr);
    const [prior] = fs.readdirSync(workspaces);
    assert.ok(prior);
    for (const file of ["staged-0.pdf", "staged-1.pdf"]) {
        execFileSync("qpdf", ["--check", path.join(workspaces, prior, file)], { stdio: "pipe" });
    }
    fs.mkdirSync(downloads);
    const next = run(["--output", path.join(root, "new.pdf"), image]);
    assert.equal(next.status, 0, next.stdout + next.stderr);
    assert.deepEqual(fs.readdirSync(downloads).sort(), ["first.pdf", "second.pdf"]);
    assert.equal(next.stdout.split("Recovered from an interrupted earlier run").length, 3);
    assert.deepEqual(fs.readdirSync(workspaces), []);
});


function pendingStage(area) {
    const { root, workspaces, witness, run } = area;
    const final = path.join(root, "first.pdf");
    const crashed = run(["--output", final, image], { fault: "crash-after-stage-mkdir", final });
    assert.equal(crashed.signal, "SIGKILL", crashed.stdout + crashed.stderr);
    const stage = fs.readFileSync(witness, "utf8");
    verifyPendingJournal(workspaces, stage);
    return stage;
}

test("unreadable old staging allows recovery and a new PDF with native detail in machine diagnostics", { skip: !POSIX }, (context) => {
    const area = fixture(context);
    const { root, downloads, witness, run } = area;
    const stage = pendingStage(area);
    const fault = { fault: "refuse-old-stage-inspection", final: stage };
    const result = run(["--output", path.join(root, "new.pdf"), image], fault);
    assert.equal(result.status, 0, result.stdout + result.stderr);
    assert.match(result.stdout, /Recovered from an interrupted earlier run/u);
    assert.match(result.stdout, /Staging entries from an interrupted run could not be safely removed/u);
    assert.doesNotMatch(result.stdout + result.stderr, /Injected old staging lookup I\/O error/u);
    assert.equal(fs.readFileSync(witness, "utf8"), stage);
    const request = path.join(root, "later.json");
    fs.writeFileSync(request, JSON.stringify({ schemaVersion: 2, contract: "image-files-to-pdf/request/destination", inputs: [image],
        destination: { kind: "file", path: path.join(root, "later.pdf") } }));
    const replay = run(["convert", "--request", request], { ...fault, operation: "machine" });
    assert.equal(replay.status, 0, replay.stdout + replay.stderr);
    const receipt = parseReceipt(replay.stdout);
    assert.equal(receipt.documents[0].state, "saved");
    assert.deepEqual(receipt.diagnostics.map(({ kind }) => kind), ["interrupted-staging-retained"]);
    const [issue] = receipt.diagnostics[0].issues;
    assert.equal(issue.message, "A staging entry could not be safely removed.");
    assert.deepEqual(issue.diagnostic, { path: stage, message: "Injected old staging lookup I/O error." });
    assert.deepEqual(fs.readdirSync(downloads), ["first.pdf"]);
    assert.deepEqual(fs.readdirSync(stage), []);
    execFileSync("qpdf", ["--check", path.join(downloads, "first.pdf")], { stdio: "pipe" });
});

function validatorTrace(root) {
    const tool = path.join(root, "pdfcpu-trace");
    const trace = path.join(root, "validation-trace");
    const actual = execFileSync("/usr/bin/which", ["pdfcpu"], { encoding: "utf8" }).trim();
    fs.writeFileSync(tool, `#!/bin/sh
case "$*" in *adopt-*/staged-0.pdf*)
    echo checked >> "$IFTP_VALIDATION_TRACE"
    if [ "\${IFTP_VALIDATION_REFUSED:-}" = yes ]; then
        echo 'A previously staged file could not be opened: input/output error' >&2
        exit 1
    fi
esac
exec "$IFTP_REAL_PDFCPU" "$@"
`, { mode: 0o700 });
    return { trace, options: { variables: { IMAGE_FILES_TO_PDF_PDFCPU: tool, IFTP_REAL_PDFCPU: actual, IFTP_VALIDATION_TRACE: trace } } };
}

const brokenPageTree = "%PDF-1.7\n1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n%%EOF\n";

for (const [description, contents, expectedError] of [
    ["a missing PDF header", "invalid PDF content", /unable to find trailer dictionary/u],
    ["a broken PDF page tree", brokenPageTree, /root of pages tree has no \/Kids array/u]
]) {
    test(`${description} is discarded once while its unverified stage and journal remain`, { skip: !POSIX }, (context) => {
        const area = fixture(context);
        const { root, downloads, workspaces, run } = area;
        const stage = pendingStage(area);
        const [abandoned] = fs.readdirSync(workspaces);
        const privatePdf = path.join(workspaces, abandoned, "staged-0.pdf");
        fs.writeFileSync(privatePdf, contents);
        const checked = spawnSync("qpdf", ["--check", privatePdf], { encoding: "utf8" });
        assert.equal(checked.status, 2, checked.stderr);
        assert.match(checked.stderr, expectedError);
        const { trace, options } = validatorTrace(root);
        for (const attempt of [1, 2]) {
            const output = path.join(root, `new-${attempt}.pdf`);
            const result = run(["--output", output, image], options);
            assert.equal(result.status, 0, result.stdout + result.stderr);
            assert.match(result.stdout, /Staging entries from an interrupted run could not be safely removed/u);
            assert.doesNotMatch(result.stdout, /Recovered from an interrupted earlier run|could not be verified and remains in private storage/u);
            assert.deepEqual(fs.readdirSync(downloads), []);
            assert.deepEqual(fs.readdirSync(stage), []);
            const [recorded] = fs.readdirSync(workspaces);
            const workspace = path.join(workspaces, recorded);
            assert.deepEqual(fs.readdirSync(workspace).sort(), ["owner.json", "retain"]);
            assert.equal(JSON.parse(fs.readFileSync(path.join(workspace, "retain"), "utf8")).discarded, true);
        }
        assert.equal(fs.readFileSync(trace, "utf8"), "checked\n");
    });
}

test("missing private PDF leaves only the pending stage, then retires its journal when the stage is absent", { skip: !POSIX }, (context) => {
    const area = fixture(context);
    const { root, downloads, workspaces, run } = area;
    const stage = pendingStage(area);
    const [abandoned] = fs.readdirSync(workspaces);
    fs.unlinkSync(path.join(workspaces, abandoned, "staged-0.pdf"));
    const first = run(["--output", path.join(root, "first-new.pdf"), image]);
    assert.equal(first.status, 0, first.stdout + first.stderr);
    assert.match(first.stdout, /Staging entries from an interrupted run could not be safely removed/u);
    assert.doesNotMatch(first.stdout, /could not be verified and remains in private storage/u);
    const [adopted] = fs.readdirSync(workspaces);
    assert.deepEqual(fs.readdirSync(path.join(workspaces, adopted)).sort(), ["owner.json", "retain"]);
    fs.rmdirSync(stage);
    const next = run(["--output", path.join(root, "second-new.pdf"), image]);
    assert.equal(next.status, 0, next.stdout + next.stderr);
    assert.doesNotMatch(next.stdout, /could not be verified and remains in private storage/u);
    assert.deepEqual(fs.readdirSync(workspaces), []);
    assert.deepEqual(fs.readdirSync(downloads), []);
});

function verifyMachineLookupFailure({ root, run, fault, raw, witness }) {
    const output = path.join(root, "second-new.pdf");
    const request = path.join(root, "second.json");
    fs.writeFileSync(request, JSON.stringify({ schemaVersion: 2, contract: "image-files-to-pdf/request/destination", inputs: [image],
        destination: { kind: "file", path: output } }));
    const second = run(["convert", "--request", request], { ...fault, operation: "machine" });
    assert.equal(second.status, 0, second.stdout + second.stderr);
    const receipt = parseReceipt(second.stdout);
    assert.equal(receipt.documents[0].state, "saved");
    const deferred = receipt.diagnostics.find(({ kind }) => kind === "interrupted-validation-deferred");
    const [issue] = deferred.issues;
    assert.equal(issue.message, "An interrupted PDF could not be verified and remains in private storage.");
    assert.equal(issue.diagnostic.code, "EIO");
    assert.equal(issue.diagnostic.message, raw);
    assert.equal(issue.diagnostic.path, fs.readFileSync(witness, "utf8"));
}

test("an operational private PDF lookup leaves new conversions independent and recovery retryable", { skip: !POSIX }, (context) => {
    const area = fixture(context);
    const { root, downloads, workspaces, witness, run } = area;
    const stage = pendingStage(area);
    const fault = { fault: "refuse-private-candidate-lookup" };
    const raw = "Injected private candidate lookup I/O error.";
    const first = run(["--output", path.join(root, "first-new.pdf"), image], fault);
    assert.equal(first.status, 0, first.stdout + first.stderr);
    assert.match(first.stdout, /An interrupted PDF could not be verified and remains in private storage/u);
    assert.equal((first.stdout + first.stderr).includes(raw), false);
    const firstCandidate = fs.readFileSync(witness, "utf8");
    execFileSync("qpdf", ["--check", firstCandidate], { stdio: "pipe" });
    verifyMachineLookupFailure({ root, run, fault, raw, witness });
    assert.deepEqual(fs.readdirSync(downloads), []);
    for (const name of ["third-new.pdf", "fourth-new.pdf"]) {
        const result = run(["--output", path.join(root, name), image]);
        assert.equal(result.status, 0, result.stdout + result.stderr);
        assert.equal(result.stdout.includes("Recovered from an interrupted earlier run"), name === "third-new.pdf");
    }
    assert.deepEqual(fs.readdirSync(downloads), ["first.pdf"]);
    assert.deepEqual(fs.readdirSync(stage), []);
    const [recorded] = fs.readdirSync(workspaces);
    assert.deepEqual(fs.readdirSync(path.join(workspaces, recorded)).sort(), ["owner.json", "retain"]);
    execFileSync("qpdf", ["--check", path.join(downloads, "first.pdf")], { stdio: "pipe" });
});

test("operational validation failure retains a valid private candidate for a later successful retry", { skip: !POSIX }, (context) => {
    const area = fixture(context);
    const { root, downloads, workspaces, run } = area;
    const stage = pendingStage(area);
    const { options } = validatorTrace(root);
    const deferred = run(["--output", path.join(root, "new.pdf"), image], {
        variables: { ...options.variables, IFTP_VALIDATION_REFUSED: "yes" }
    });
    assert.equal(deferred.status, 0, deferred.stdout + deferred.stderr);
    assert.match(deferred.stdout, /An interrupted PDF could not be verified and remains in private storage/u);
    assert.doesNotMatch(deferred.stdout + deferred.stderr, /input\/output error/u);
    const [recorded] = fs.readdirSync(workspaces);
    execFileSync("qpdf", ["--check", path.join(workspaces, recorded, "staged-0.pdf")], { stdio: "pipe" });
    assert.deepEqual(fs.readdirSync(downloads), []);
    const later = run(["--output", path.join(root, "later.pdf"), image]);
    assert.equal(later.status, 0, later.stdout + later.stderr);
    assert.match(later.stdout, /Recovered from an interrupted earlier run/u);
    assert.deepEqual(fs.readdirSync(downloads), ["first.pdf"]);
    assert.deepEqual(fs.readdirSync(stage), []);
});
