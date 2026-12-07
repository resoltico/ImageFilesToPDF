"use strict";

const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const { fixture, image, POSIX } = require("../../integration/lib/workspace-fixture.cjs");

const isolatedDownloads = POSIX ? undefined : "exclusive-rename-unsupported";
const volume = process.env.IFTP_TEST_CLAIM_VOLUME;

function assertAdopted({ root, downloads, workspaces, run }, { final, written, complete }) {
    assert.equal(fs.statSync(final).size, written);
    const next = run(["--output", path.join(root, "next.pdf"), image], { fault: isolatedDownloads });
    assert.equal(next.status, 0, next.stdout + next.stderr);
    assert.equal(fs.existsSync(final), complete);
    if (complete) {
        assert.match(next.stdout, /An earlier run saved a PDF at/u);
        assert.deepEqual(fs.readdirSync(downloads), []);
    }
    const settled = complete ? final : path.join(downloads, path.basename(final));
    execFileSync("qpdf", ["--check", settled], { stdio: "pipe" });
    assert.deepEqual(fs.readdirSync(workspaces), []);
}

for (const bytes of [0, 64, -1]) {
    for (const stop of [false, true]) {
        test(`${stop ? "Stop" : "Adoption"} settles an exclusive claim after ${bytes < 0 ? "the full copy" : `${bytes} bytes`}`, (context) => {
            const area = fixture(context);
            const { root, downloads, workspaces, witness, run } = area;
            const folder = volume ? fs.realpathSync.native(volume) : root;
            const final = path.join(folder, `claim-${stop ? "stop" : "crash"}-${bytes}.pdf`);
            context.after(() => fs.rmSync(final, { force: true }));
            const interrupted = run(["--output", final, image], {
                fault: stop ? "stop-during-exclusive-create" : "crash-during-exclusive-create",
                final, variables: { IFTP_TEST_CLAIM_BYTES: String(bytes) }
            });
            const written = Number(fs.readFileSync(witness, "utf8"));
            if (bytes < 0) { assert.ok(written > 64); }
            else { assert.equal(written, bytes); }
            if (stop) {
                if (bytes >= 0) { assert.match(interrupted.stdout + interrupted.stderr, /Stopped/u); }
                assert.equal(fs.existsSync(final), bytes < 0);
                assert.deepEqual(fs.readdirSync(workspaces), []);
                assert.deepEqual(fs.readdirSync(downloads), []);
            } else {
                if (POSIX) { assert.equal(interrupted.signal, "SIGKILL"); }
                else { assert.notEqual(interrupted.status, 0); }
                assertAdopted(area, { final, written, complete: bytes < 0 });
            }
        });
    }
}
