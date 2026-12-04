import { createHash } from "node:crypto";
import { readFile, readdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { artifactName, nodeArtifactName } from "./artifact-files.mjs";
import { isEntryPoint, root } from "./repository.mjs";

const CHECKSUMS = "SHA256SUMS";
export const CANDIDATE_DOCS = Object.freeze(["INSTALL.txt", "LICENSE"]);
const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");

async function subjects() {
    const { name, version } = JSON.parse(await readFile(path.join(root, "package.json"), "utf8"));
    return [artifactName, nodeArtifactName, `${name}-${version}.tgz`, ...CANDIDATE_DOCS];
}

async function checksums(folder, files) {
    return (await Promise.all(files.map(async (file) =>
        `${sha256(await readFile(path.join(folder, file)))}  ${file}\n`))).join("");
}

export async function sealCandidate(folder) {
    const manifest = await checksums(folder, await subjects());
    await writeFile(path.join(folder, CHECKSUMS), manifest, { flag: "wx" });
    return sha256(manifest);
}

export async function verifyCandidate(folder, expected) {
    const files = await subjects();
    const entries = await readdir(folder, { withFileTypes: true });
    if (entries.length !== files.length + 1 ||
        entries.some((entry) => !entry.isFile() || ![...files, CHECKSUMS].includes(entry.name))) {
        throw new Error("The release candidate does not contain only the required files.");
    }
    const manifest = await readFile(path.join(folder, CHECKSUMS), "utf8");
    if (sha256(manifest) !== expected || manifest !== await checksums(folder, files)) {
        throw new Error("The release candidate bytes do not match the prepared candidate.");
    }
}

if (isEntryPoint(import.meta.url)) {
    const [, , command, directory, expected] = process.argv;
    if (command !== "verify" || !directory || !expected) {
        throw new Error("Usage: node tools/release-candidate.mjs verify <directory> <digest>");
    }
    await verifyCandidate(path.resolve(directory), expected);
}
