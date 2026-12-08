"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");

const repo = "owner/project";
const ref = "refs/heads/main";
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

test("pre-tag verification requires attestations for the exact main commit and signer", async () => {
    const { verifyReleaseSource } = await import("../../release-provenance.mjs");
    const check = (options) => verifyReleaseSource(context, ["same-bytes.tgz"], github(options));
    assert.doesNotThrow(() => check());
    assert.throws(() => check({ signer: `${repo}/.github/workflows/other.yml` }), /refused --signer-workflow/u);
    assert.throws(() => check({ source: "refs/tags/v1.2.3" }), /refused --source-ref/u);
    assert.throws(() => check({ digest: "0".repeat(40) }), /refused --source-digest/u);
    assert.doesNotThrow(() => verifyReleaseSource(context, ["same-bytes.tgz"], (args) => {
        assert.equal(args[0], "attestation", "An uncreated tag must not be queried.");
    }));
    assert.throws(() => verifyReleaseSource({ ...context, ref: "refs/heads/topic" }, ["same-bytes.tgz"], github()), /must come from main/u);
    assert.throws(() => verifyReleaseSource(context, [], github()), /subjects are required/u);
});

test("post-tag verification checks the immutable tag independently of the attestation ref", async () => {
    const { verifyReleaseSource } = await import("../../release-provenance.mjs");
    const tagged = { ...context, releaseTag: "v1.2.3" };
    assert.doesNotThrow(() => verifyReleaseSource(tagged, ["same-bytes.tgz"], github()));
    assert.throws(() => verifyReleaseSource(tagged, ["same-bytes.tgz"], github({ target: "b".repeat(40) })), /does not point/u);
    assert.throws(() => verifyReleaseSource({ ...context, releaseTag: "main" }, ["same-bytes.tgz"], github()), /versioned release tag/u);
});
