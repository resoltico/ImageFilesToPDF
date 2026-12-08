/*
 * Creates the immutable release tag at the qualified commit and publishes the
 * qualified files under it.
 *
 * Runs only after every qualification job has passed, so a tag always names a
 * qualified commit. A rerun after a publication failure resumes: it accepts a
 * tag that already names the same commit and a published release whose assets
 * have the same bytes, and it replaces only an unpublished draft.
 */
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { isEntryPoint } from "./repository.mjs";
import { tagCommit, verifyReleaseSource } from "./release-provenance.mjs";

const output = { encoding: "utf8" };
const TAG_PATTERN = /^v(?<version>\d+\.\d+\.\d+)$/u;

function missing(error) {
    return /HTTP 404|release not found/u.test(`${error.stderr ?? ""}${error.message}`);
}

/** Creates the annotated tag, or confirms an existing one names the same commit. */
export function ensureTag({ repo, tag, commit, title }, gh) {
    const ref = `refs/tags/${tag}`;
    try {
        const existing = tagCommit(repo, ref, gh);
        if (existing !== commit) { throw new Error(`Release tag ${tag} already names ${existing}, not ${commit}.`); }
        return "existing";
    } catch (error) {
        if (!missing(error)) { throw error; }
    }
    const object = JSON.parse(gh(["api", "--method", "POST", `repos/${repo}/git/tags`,
        "-f", `tag=${tag}`, "-f", `message=${title}`, "-f", `object=${commit}`, "-f", "type=commit"], output)).sha;
    gh(["api", "--method", "POST", `repos/${repo}/git/refs`, "-f", `ref=${ref}`, "-f", `sha=${object}`], output);
    return "created";
}

function currentRelease({ repo, tag }, gh) {
    try {
        return JSON.parse(gh(["release", "view", tag, "--repo", repo, "--json", "isDraft,assets"], output));
    } catch (error) {
        if (!missing(error)) { throw error; }
        return undefined;
    }
}

/** Publishes the release, or confirms a published one carries the same bytes. */
export function ensureRelease({ repo, tag, title, notes, files }, gh) {
    let release = currentRelease({ repo, tag }, gh);
    if (release?.isDraft) {
        gh(["release", "delete", tag, "--repo", repo, "--yes"], output);
        release = undefined;
    }
    if (release === undefined) {
        gh(["release", "create", tag, ...files.map(({ file }) => file), "--repo", repo, "--verify-tag",
            "--title", title, "--notes-file", notes], { stdio: "inherit" });
        return "created";
    }
    const published = new Map(release.assets.map(({ name, digest }) => [name, digest]));
    const expected = new Map(files.map(({ file, digest }) => [path.basename(file), `sha256:${digest}`]));
    const same = published.size === expected.size && [...expected].every(([name, digest]) => published.get(name) === digest);
    if (!same) { throw new Error(`Published release ${tag} does not carry the qualified files.`); }
    return "existing";
}

export function publishRelease({ repo, commit, tag, notes, files }, gh) {
    const version = TAG_PATTERN.exec(tag)?.groups.version;
    if (version === undefined) { throw new Error("A versioned release tag is required."); }
    if (!/^[\da-f]{40}$/u.test(commit)) { throw new Error("The qualified commit SHA is required."); }
    if (files.length === 0) { throw new Error("Release files are required."); }
    const title = `Image Files to PDF ${version}`;
    const tagged = ensureTag({ repo, tag, commit, title }, gh);
    verifyReleaseSource({ repo, ref: "refs/heads/main", commit, releaseTag: tag }, files.map(({ file }) => file), gh);
    const released = ensureRelease({ repo, tag, title, notes, files }, gh);
    return { tagged, released };
}

if (isEntryPoint(import.meta.url)) {
    const { GITHUB_REPOSITORY: repo, GITHUB_SHA: commit } = process.env;
    const [, , tag, notes, directory] = process.argv;
    if (!repo || !tag || !notes || !directory) { throw new Error("usage: node tools/publish-release.mjs <tag> <notes> <release-dir>"); }
    const files = readdirSync(directory).sort().map((name) => {
        const file = path.join(directory, name);
        return { file, digest: createHash("sha256").update(readFileSync(file)).digest("hex") };
    });
    const result = publishRelease({ repo, commit: commit ?? "", tag, notes, files },
        (command, options) => execFileSync("gh", command, options));
    console.log(`release tag ${tag}: ${result.tagged}; release: ${result.released}`);
}
