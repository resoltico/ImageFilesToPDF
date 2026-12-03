import { createHash } from "node:crypto";
import { copyFile, mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { packPackage } from "./npm-package.mjs";
import { artifactName, nodeArtifactName } from "./artifact-files.mjs";
import { root } from "./repository.mjs";

const CHECKSUMS = "SHA256SUMS";
const DOCS = ["INSTALL.txt", "LICENSE"];
const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");

async function subjects() {
    const { name, version } = JSON.parse(await readFile(path.join(root, "package.json"), "utf8"));
    return [artifactName, nodeArtifactName, `${name}-${version}.tgz`, ...DOCS];
}

async function checksums(folder, files) {
    return (await Promise.all(files.map(async (file) =>
        `${sha256(await readFile(path.join(folder, file)))}  ${file}\n`))).join("");
}

export async function prepareCandidate(folder) {
    await mkdir(folder);
    const files = await subjects();
    await Promise.all([
        ...[artifactName, nodeArtifactName].map((file) => copyFile(path.join(root, "dist", file), path.join(folder, file))),
        ...DOCS.map((file) => copyFile(path.join(root, file), path.join(folder, file))),
        packPackage(folder)
    ]);
    const manifest = await checksums(folder, files);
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

if (process.argv[1] === fileURLToPath(import.meta.url)) {
    const [, , command, directory, expected] = process.argv;
    const folder = path.resolve(directory);
    if (command === "prepare") { process.stdout.write(`${await prepareCandidate(folder)}\n`); }
    else if (command === "verify") { await verifyCandidate(folder, expected); }
    else { throw new Error("Specify prepare or verify for the release candidate."); }
}
