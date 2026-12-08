import { execFileSync } from "node:child_process";
import { isEntryPoint } from "./repository.mjs";

const output = { encoding: "utf8" };

export function tagCommit(repo, ref, gh) {
    if (!ref.startsWith("refs/tags/")) { throw new Error("Release provenance requires a tag ref."); }
    const tag = encodeURIComponent(ref.slice("refs/tags/".length));
    const { object } = JSON.parse(gh(["api", `repos/${repo}/git/ref/tags/${tag}`], output));
    if (object.type === "commit") { return object.sha; }
    if (object.type !== "tag") { throw new Error(`The release tag targets a ${object.type}.`); }
    const annotated = JSON.parse(gh(["api", `repos/${repo}/git/tags/${object.sha}`], output)).object;
    if (annotated.type !== "commit") { throw new Error(`The annotated release tag targets a ${annotated.type}.`); }
    return annotated.sha;
}

export function verifyReleaseSource({ repo, ref, commit, releaseTag }, subjects, gh) {
    if (ref !== "refs/heads/main") { throw new Error("Release attestations must come from main."); }
    if (subjects.length === 0) { throw new Error("Release attestation subjects are required."); }
    if (releaseTag !== undefined && !/^v\d+\.\d+\.\d+$/u.test(releaseTag)) {
        throw new Error("A versioned release tag is required.");
    }
    for (const subject of subjects) {
        gh(["attestation", "verify", subject, "--repo", repo,
            "--signer-workflow", `${repo}/.github/workflows/release.yml`,
            "--source-ref", ref, "--source-digest", commit], { stdio: "inherit" });
    }
    if (releaseTag !== undefined && tagCommit(repo, `refs/tags/${releaseTag}`, gh) !== commit) {
        throw new Error(`Release tag ${releaseTag} does not point at ${commit}.`);
    }
}

if (isEntryPoint(import.meta.url)) {
    const { GITHUB_REPOSITORY: repo, GITHUB_REF: ref, GITHUB_SHA: commit } = process.env;
    if (!repo || !ref || !/^[\da-f]{40}$/u.test(commit ?? "")) { throw new Error("GitHub release source identity is required."); }
    const [, , ...args] = process.argv;
    const [option, tag, ...tagged] = args;
    const hasTag = option === "--release-tag";
    const releaseTag = hasTag ? tag ?? "" : undefined;
    const subjects = hasTag ? tagged : args;
    verifyReleaseSource({ repo, ref, commit, releaseTag }, subjects, (command, options) => execFileSync("gh", command, options));
}
