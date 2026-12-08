"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");

const repo = "owner/project";
const commit = "a".repeat(40);
const tag = "v1.2.3";
const files = [{ file: "release/app.tgz", digest: "1".repeat(64) }, { file: "release/SHA256SUMS", digest: "2".repeat(64) }];
const request = { repo, commit, tag, notes: "notes.md", files };

function notFound(text) {
    return Object.assign(new Error("Command failed"), { stderr: text });
}

function attestation(args) {
    assert.equal(args[args.indexOf("--source-ref") + 1], "refs/heads/main");
    assert.equal(args[args.indexOf("--source-digest") + 1], commit);
    return "";
}

function createdRelease(args) {
    assert.deepEqual(args.slice(2, 4), [tag, "release/app.tgz"]);
    assert.ok(args.includes("--verify-tag"));
    assert.equal(args[args.indexOf("--title") + 1], "Image Files to PDF 1.2.3");
    assert.equal(args[args.indexOf("--notes-file") + 1], "notes.md");
}

/** A fake gh holding one repository's tag and release, recording every write. */
function github({ tagTarget, release, failure } = {}) {
    const writes = [];
    const state = { target: tagTarget, release };
    const writeGit = (args) => {
        writes.push(args.slice(3));
        if (args[3].endsWith("/git/tags")) { return JSON.stringify({ sha: "tag-object" }); }
        assert.deepEqual(args.slice(3), [`repos/${repo}/git/refs`, "-f", `ref=refs/tags/${tag}`, "-f", "sha=tag-object"]);
        state.target = commit;
        return "{}";
    };
    const readGit = (args) => {
        if (args[1] === `repos/${repo}/git/ref/tags/${tag}`) {
            if (state.target === undefined) { throw notFound("gh: Not Found (HTTP 404)"); }
            return JSON.stringify({ object: { type: "tag", sha: "tag-object" } });
        }
        assert.equal(args[1], `repos/${repo}/git/tags/tag-object`);
        return JSON.stringify({ object: { type: "commit", sha: state.target } });
    };
    const releases = (args) => {
        if (args[1] === "view") {
            if (state.release === undefined) { throw notFound("release not found"); }
            return JSON.stringify(state.release);
        }
        writes.push(args.slice(0, 3));
        if (args[1] === "delete") { state.release = undefined; }
        if (args[1] === "create") { createdRelease(args); }
        return "";
    };
    const gh = (args) => {
        if (failure) { throw failure; }
        if (args[0] === "attestation") { return attestation(args); }
        if (args[0] === "api") { return args[1] === "--method" ? writeGit(args) : readGit(args); }
        return releases(args);
    };
    return { gh, writes };
}

const publishedAssets = files.map(({ file, digest }) => ({ name: file.slice("release/".length), digest: `sha256:${digest}` }));

test("a first publication creates the annotated tag at the qualified commit, then the release", async () => {
    const { publishRelease } = await import("../../publish-release.mjs");
    const { gh, writes } = github();
    assert.deepEqual(publishRelease(request, gh), { tagged: "created", released: "created" });
    assert.deepEqual(writes[0], [`repos/${repo}/git/tags`, "-f", `tag=${tag}`, "-f", "message=Image Files to PDF 1.2.3",
        "-f", `object=${commit}`, "-f", "type=commit"]);
    assert.deepEqual(writes.slice(2), [["release", "create", tag]]);
});

test("a retry accepts the same tag and bytes and refuses anything else", async () => {
    const { publishRelease } = await import("../../publish-release.mjs");
    const resumed = github({ tagTarget: commit, release: { isDraft: false, assets: publishedAssets } });
    assert.deepEqual(publishRelease(request, resumed.gh), { tagged: "existing", released: "existing" });
    assert.deepEqual(resumed.writes, []);

    const moved = github({ tagTarget: "b".repeat(40) });
    assert.throws(() => publishRelease(request, moved.gh), /already names b{40}/u);
    assert.deepEqual(moved.writes, []);

    for (const assets of [
        [publishedAssets[0], { ...publishedAssets[1], digest: `sha256:${"3".repeat(64)}` }],
        [publishedAssets[0]],
        [...publishedAssets, { name: "extra.txt", digest: `sha256:${"4".repeat(64)}` }]
    ]) {
        const changed = github({ tagTarget: commit, release: { isDraft: false, assets } });
        assert.throws(() => publishRelease(request, changed.gh), /does not carry the qualified files/u);
        assert.deepEqual(changed.writes, []);
    }
});

test("an unpublished draft left by a failed attempt is replaced", async () => {
    const { publishRelease } = await import("../../publish-release.mjs");
    const { gh, writes } = github({ tagTarget: commit, release: { isDraft: true, assets: [] } });
    assert.deepEqual(publishRelease(request, gh), { tagged: "existing", released: "created" });
    assert.deepEqual(writes, [["release", "delete", tag], ["release", "create", tag]]);
});

test("publication refuses malformed input and surfaces unexpected GitHub failures", async () => {
    const { publishRelease } = await import("../../publish-release.mjs");
    const { gh, writes } = github();
    assert.throws(() => publishRelease({ ...request, tag: "1.2.3" }, gh), /versioned release tag/u);
    assert.throws(() => publishRelease({ ...request, tag: "v1.2" }, gh), /versioned release tag/u);
    assert.throws(() => publishRelease({ ...request, commit: "main" }, gh), /commit SHA is required/u);
    assert.throws(() => publishRelease({ ...request, files: [] }, gh), /files are required/u);
    assert.deepEqual(writes, []);
    const outage = notFound("gh: Server Error (HTTP 502)");
    assert.throws(() => publishRelease(request, github({ failure: outage }).gh), (error) => error === outage);
});
