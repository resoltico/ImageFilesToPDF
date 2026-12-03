"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");

const repo = "owner/project";
const ref = "refs/tags/v1.2.3";
const commit = "a".repeat(40);
const context = { repo, ref, commit };

function github({ target = commit, signer = `${repo}/.github/workflows/release.yml`, source = ref, digest = commit } = {}) {
    return (args) => {
        if (args[0] === "api") {
            if (args[1].endsWith("/git/ref/tags/v1.2.3")) { return JSON.stringify({ object: { type: "tag", sha: "tag-object" } }); }
            assert.equal(args[1], `repos/${repo}/git/tags/tag-object`);
            return JSON.stringify({ object: { type: "commit", sha: target } });
        }
        assert.deepEqual(args.slice(0, 5), ["attestation", "verify", "same-bytes.tgz", "--repo", repo]);
        const evidence = new Map([["--signer-workflow", signer], ["--source-ref", source], ["--source-digest", digest]]);
        for (const [option, value] of evidence) {
            if (args[args.indexOf(option) + 1] !== value) { throw new Error(`Attestation refused ${option}`); }
        }
        return "";
    };
}

test("identical payload bytes never substitute for the expected signer, ref, or commit", async () => {
    const { verifyReleaseSource } = await import("../../release-provenance.mjs");
    const check = (options) => verifyReleaseSource(context, ["same-bytes.tgz"], github(options));
    assert.doesNotThrow(() => check());
    assert.throws(() => check({ signer: `${repo}/.github/workflows/other.yml` }), /refused --signer-workflow/u);
    assert.throws(() => check({ source: "refs/heads/main" }), /refused --source-ref/u);
    assert.throws(() => check({ digest: "0".repeat(40) }), /refused --source-digest/u);
    assert.throws(() => check({ target: "b".repeat(40) }), /no longer points/u);
});
