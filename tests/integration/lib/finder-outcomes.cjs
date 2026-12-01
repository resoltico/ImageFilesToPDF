"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { execFileSync } = require("node:child_process");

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
    const outcome = `${JSON.stringify({ type: "outcome", receipt: engineReceipt })}\n`;
    for (const trailing of ["", "{incomplete\n"]) {
        const alternate = `process.stdout.write(${JSON.stringify(hello(bundle.identity))});
            process.stdin.once("data", () => {
                process.stderr.write("Fixture end failure.\\n");
                process.stdout.write(${JSON.stringify(outcome + trailing)}, () => process.exit(7));
            });`;
        const { receipt } = invoke(probe, fixture, { alternate });
        assert.deepEqual(receipt.documents, engineReceipt.documents);
        assert.deepEqual(receipt.rejected, engineReceipt.rejected);
        assert.equal(receipt.elapsedMs, engineReceipt.elapsedMs);
        assert.equal(receipt.issues.at(-1).stage, "reporting");
        assert.ok(fs.existsSync(receipt.documents[0].output));
    }
}

function verifyExactPreview(invoke, probe, fixture) {
    const exactDestination = path.join(fixture.home, "archive annex.pdf");
    const before = fs.readdirSync(fixture.photos);
    const { engineReceipt, previews } = invoke(probe, fixture, { exactDestination });
    assert.equal(previews.length, 1);
    const [{ plan, issues }] = previews;
    assert.deepEqual(issues, []);
    assert.equal(plan.settings.imageMetadata, "preserve");
    assert.equal(plan.destination.kind, "file");
    assert.equal(plan.documents[0].intended, exactDestination);
    assert.equal(engineReceipt.documents[0].output, exactDestination);
    assert.deepEqual(plan.documents[0].sources, engineReceipt.documents[0].sources);
    assert.deepEqual(fs.readdirSync(fixture.photos), before);
    execFileSync("qpdf", ["--check", exactDestination], { stdio: "pipe" });
}

function verifyExplicitConsent(invoke, probe, fixture) {
    for (const reselect of ["choose", "automatic"]) {
        for (const stop of [true, false]) {
            const directory = fs.mkdtempSync(path.join(fixture.home, "consent-"));
            const source = path.join(directory, "photo.png");
            fs.copyFileSync(path.join(fixture.photos, "visible.png"), source);
            const intended = path.join(directory, reselect === "choose" ? "annex.pdf" : "photo.pdf");
            const destination = reselect === "choose" ? intended : null;
            const { consentEvents, engineReceipt } = invoke(probe, fixture,
                { consent: { path: destination, source, intended, reselect, stop } });
            assert.deepEqual(consentEvents.slice(1), [
                { action: reselect, primary: "Create", exists: false },
                { action: "submit", primary: "Create", exists: false }
            ]);
            assert.equal(engineReceipt.state, stop ? "canceled" : "complete");
            assert.equal(fs.existsSync(intended), !stop);
            if (!stop) { assert.equal(engineReceipt.documents[0].output, intended); }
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

module.exports = { verifySessionFaults, verifyExactPreview, verifyExplicitConsent, verifyMissingApproval };
