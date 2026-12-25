"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { execFileSync, spawnSync } = require("node:child_process");
const { interruptBeforePublication } = require("./interrupted-pdf.cjs");
const { outcomePackets } = require("../../../src/finder-wire/outcome.js");
const { previewContext } = require("../../unit/ports/preview-context.cjs");

function alternatePeer(hello, receipt, terminal) {
    const [{ sources, output }] = receipt.documents;
    const replies = {
        start: { type: "settings-needed", context: previewContext(sources.length) },
        settings: { type: "preview", previewId: 1, issues: [], plan: { settings: receipt.settings, destination: { kind: "beside-sources", mode: "combined" },
            documents: [{ sources, target: { kind: "automatic", path: output, occupancy: "occupied" } }] } }
    };
    const accepted = `${JSON.stringify({ type: "settings-accepted", values: receipt.settings })}\n`;
    return `const replies = ${JSON.stringify(replies)};
        process.stdout.write(${JSON.stringify(hello)});
        require("node:readline").createInterface({ input: process.stdin }).on("line", (line) => {
            const { type } = JSON.parse(line);
            if (type !== "create") { process.stdout.write(JSON.stringify(replies[type]) + "\\n"); return; }
            process.stderr.write("Fixture end failure.\\n");
            process.stdout.write(${JSON.stringify(accepted + terminal)}, () => process.exit(7));
        });`;
}

function verifyPartialOutcome(invoke, { probe, fixture }, alternate, engineReceipt) {
    const { receipt } = invoke(probe, fixture, { alternate });
    assert.deepEqual(receipt.documents.map(({ output }) => output), [engineReceipt.documents[0].output]);
    assert.equal(receipt.state, "incomplete");
    assert.ok(receipt.issues.some(({ code }) => code === "outcome-unconfirmed"));
}

function verifySessionFaults(invoke, { probe, fixture, bundle, work }) {
    const { VERSION } = require("../../../src/core/product.js");
    const hello = (identity) => `${JSON.stringify({ type: "hello", version: VERSION, runtime: process.versions.node, identity })}\n`;
    const unexpected = path.join(work, "unexpected-start");
    const mismatch = `process.stdout.write(${JSON.stringify(hello("different-build"))});
        process.stdin.on("data", () => require("node:fs").writeFileSync(${JSON.stringify(unexpected)}, "unexpected"));`;
    const { receipt: wrong, events } = invoke(probe, fixture, { alternate: mismatch });
    assert.equal(wrong.state, "setup-failed");
    assert.match(wrong.issues[0].message, /expected version/u);
    assert.deepEqual(events, []);
    assert.equal(fs.existsSync(unexpected), false);

    const { engineReceipt } = invoke(probe, fixture);
    const { first, remaining } = outcomePackets({ type: "outcome", receipt: engineReceipt });
    const packets = [first, ...remaining].map((packet) => `${JSON.stringify(packet)}\n`);
    const outcome = packets.join("");
    for (const trailing of ["", "{incomplete\n"]) {
        const alternate = alternatePeer(hello(bundle.identity), engineReceipt, outcome + trailing);
        const { receipt } = invoke(probe, fixture, { alternate });
        assert.deepEqual(receipt.documents, engineReceipt.documents);
        assert.deepEqual(receipt.rejected, engineReceipt.rejected);
        assert.equal(receipt.elapsedMs, engineReceipt.elapsedMs);
        assert.equal(receipt.issues.at(-1).stage, "reporting");
        assert.ok(fs.existsSync(receipt.documents[0].output));
    }
    verifyPartialOutcome(invoke, { probe, fixture }, alternatePeer(hello(bundle.identity), engineReceipt, packets.slice(0, 2).join("")), engineReceipt);
}

function verifyExactPreview(invoke, probe, fixture) {
    const exactDestination = path.join(fixture.home, "archive annex.pdf");
    const before = fs.readdirSync(fixture.photos);
    const { engineReceipt, previews } = invoke(probe, fixture, { exactDestination });
    assert.equal(previews.length, 1);
    const [{ plan, issues }] = previews;
    assert.deepEqual(issues, []);
    assert.equal(plan.settings.imageMetadata, "strip");
    assert.equal(plan.destination.kind, "file");
    assert.deepEqual(plan.documents[0].target, { kind: "exact-file", path: exactDestination, occupancy: "available", claimHint: "unknown" });
    assert.equal(engineReceipt.documents[0].output, exactDestination);
    assert.deepEqual(plan.documents[0].sources, engineReceipt.documents[0].sources);
    assert.deepEqual(fs.readdirSync(fixture.photos), before);
    execFileSync("qpdf", ["--check", exactDestination], { stdio: "pipe" });
}

function verifyExplicitConsent(invoke, probe, fixture) {
    for (const reselect of ["choose", "automatic", "margin"]) {
        for (const stop of [true, false]) {
            const directory = fs.mkdtempSync(path.join(fixture.home, "consent-"));
            const source = path.join(directory, "photo.png");
            fs.copyFileSync(path.join(fixture.photos, "visible.png"), source);
            const automatic = reselect === "automatic";
            const intended = path.join(directory, automatic ? "photo.pdf" : "annex.pdf");
            const destination = automatic ? null : intended;
            const { consentEvents, engineReceipt } = invoke(probe, fixture,
                { consent: { path: destination, source, intended, reselect, stop } });
            assert.deepEqual(consentEvents.slice(1), [
                { action: reselect, primary: reselect === "margin" ? "Preview" : "Create", exists: false },
                { action: "submit", primary: "Create", exists: false }
            ]);
            assert.equal(engineReceipt.state, stop ? "canceled" : "complete");
            assert.equal(fs.existsSync(intended), !stop);
            if (!stop) {
                assert.equal(engineReceipt.documents[0].output, intended);
                assert.equal(engineReceipt.settings.marginPercent, reselect === "margin" ? "5" : "0");
            }
        }
    }
}

function verifyMissingApproval(invoke, probe, fixture) {
    const target = path.join(fixture.home, "unapproved.pdf");
    const { engineReceipt } = invoke(probe, fixture, { exactDestination: target, missingPreview: true });
    assert.equal(engineReceipt.state, "canceled");
    assert.deepEqual(engineReceipt.documents, []);
    assert.ok(!fs.existsSync(target));
}

function recoverInterrupted(fixture, tools, invoke) {
    const downloads = path.join(fixture.home, "Downloads");
    fs.mkdirSync(downloads);
    const cli = process.env.IFTP_TEST_CLI ?? path.resolve(__dirname, "../../../dist/Image-Files-to-PDF.cjs");
    const run = (args, options) => spawnSync(process.execPath, [cli, ...args], { encoding: "utf8", timeout: 45000, ...options });
    const staged = interruptBeforePublication(run, path.join(fixture.photos, "visible.png"),
        path.join(fixture.home, "interrupted.pdf"), { ...process.env, HOME: fixture.home, PATH: tools });
    const result = invoke();
    assert.ok(result.receipt.diagnostics.some(({ kind }) => kind === "interrupted-recovery"), JSON.stringify(result.receipt));
    assert.deepEqual(fs.readdirSync(downloads), ["interrupted.pdf"]);
    assert.equal(fs.existsSync(staged), false);
    const recovered = path.join(downloads, "interrupted.pdf");
    execFileSync("pdfcpu", ["validate", "--conf", "disable", "--mode=strict", recovered]);
    execFileSync("qpdf", ["--check", recovered]);
    return result;
}

module.exports = { verifySessionFaults, verifyExactPreview, verifyExplicitConsent, verifyMissingApproval, recoverInterrupted };
