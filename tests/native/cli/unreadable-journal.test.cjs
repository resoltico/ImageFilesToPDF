"use strict";

const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const { fixture, image } = require("../../integration/lib/workspace-fixture.cjs");
const isolatedDownloads = process.platform === "win32" ? "exclusive-rename-unsupported" : undefined;

function damageHeader(file) {
    const original = fs.readFileSync(file, "latin1");
    assert.ok(original.includes("%ImageFilesToPDF:1"));
    fs.writeFileSync(file, original.replace("%PDF-1.7", "%NOT-PDF"), "latin1");
}

for (const valid of [true, false]) {
    test(`a dead workspace with an unreadable journal ${valid ? "recovers" : "discards"} its PDF once`, (context) => {
        const { root, downloads, workspaces, run } = fixture(context);
        const final = path.join(root, "first.pdf");
        const stopped = run(["--output", final, image], { fault: "crash-after-publication-record", final });
        assert.notEqual(stopped.status, 0, stopped.stdout + stopped.stderr);
        execFileSync("qpdf", ["--check", final], { stdio: "pipe" });
        const workspace = path.join(workspaces, fs.readdirSync(workspaces)[0]);
        const marker = path.join(workspace, "retain");
        const candidate = path.join(workspace, "staged-0.pdf");
        assert.equal(fs.existsSync(candidate), true);
        if (valid) { execFileSync("qpdf", ["--check", candidate], { stdio: "pipe" }); }
        else { damageHeader(candidate); }
        fs.writeFileSync(marker, "{");
        const next = run(["--output", path.join(root, "next.pdf"), image], { fault: isolatedDownloads });
        assert.equal(next.status, 0, next.stdout + next.stderr);
        assert.deepEqual(fs.readdirSync(workspaces), []);
        const recovered = path.join(downloads, "Recovered PDF.pdf");
        assert.equal(fs.existsSync(recovered), valid);
        if (valid) {
            execFileSync("qpdf", ["--check", recovered], { stdio: "pipe" });
            assert.match(next.stdout, /unreadable earlier recovery record was cleared[\s\S]*Recovered PDF\.pdf/u);
        } else { assert.match(next.stdout, /No valid PDF remained/u); }
        const later = run(["--output", path.join(root, "later.pdf"), image], { fault: isolatedDownloads });
        assert.equal(later.status, 0, later.stdout + later.stderr);
        assert.doesNotMatch(later.stdout, /unreadable earlier recovery record/u);
    });
}

test("unrecorded staged PDFs are each recovered with numbered names", (context) => {
    const { root, downloads, workspaces, run } = fixture(context);
    const final = path.join(root, "first.pdf");
    const stopped = run(["--output", final, image], { fault: "crash-after-publication-record", final });
    assert.notEqual(stopped.status, 0, stopped.stdout + stopped.stderr);
    execFileSync("qpdf", ["--check", final], { stdio: "pipe" });
    const [workspaceName] = fs.readdirSync(workspaces);
    const workspace = path.join(workspaces, workspaceName);
    const original = path.join(workspace, "staged-0.pdf");
    fs.copyFileSync(original, path.join(workspace, "staged-1.pdf"));
    fs.writeFileSync(path.join(workspace, "retain"), "{");
    const next = run(["--output", path.join(root, "next.pdf"), image], { fault: isolatedDownloads });
    assert.equal(next.status, 0, next.stdout + next.stderr);
    assert.deepEqual(fs.readdirSync(downloads).sort(), ["Recovered PDF 2.pdf", "Recovered PDF.pdf"]);
    assert.deepEqual(fs.readdirSync(workspaces), []);
    for (const pdfName of fs.readdirSync(downloads)) {
        execFileSync("qpdf", ["--check", path.join(downloads, pdfName)], { stdio: "pipe" });
    }
});
