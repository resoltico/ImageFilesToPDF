import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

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

export function verifyReleaseSource({ repo, ref, commit }, subjects, gh) {
    for (const subject of subjects) {
        gh(["attestation", "verify", subject, "--repo", repo,
            "--signer-workflow", `${repo}/.github/workflows/release.yml`,
            "--source-ref", ref, "--source-digest", commit], { stdio: "inherit" });
    }
    if (tagCommit(repo, ref, gh) !== commit) {
        throw new Error(`Release ref ${ref} no longer points at ${commit}.`);
    }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
    const { GITHUB_REPOSITORY: repo, GITHUB_REF: ref, GITHUB_SHA: commit } = process.env;
    if (!repo || !ref || !/^[\da-f]{40}$/u.test(commit ?? "")) { throw new Error("GitHub release source identity is required."); }
    const [, , ...subjects] = process.argv;
    verifyReleaseSource({ repo, ref, commit }, subjects, (args, options) => execFileSync("gh", args, options));
}
