import { copyFile, mkdir, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { checkedArtifacts, nodeArtifactName } from "./release.mjs";
import { CANDIDATE_DOCS, sealCandidate } from "./release-candidate.mjs";
import { packBundle } from "./npm-package.mjs";
import { isEntryPoint, root } from "./repository.mjs";

export async function prepareCandidate(folder) {
    const artifacts = await checkedArtifacts();
    await mkdir(folder);
    try {
        for (const [file, contents] of Object.entries(artifacts)) {
            await writeFile(path.join(folder, file), contents, { flag: "wx" });
        }
        for (const file of CANDIDATE_DOCS) {
            await copyFile(path.join(root, file), path.join(folder, file));
        }
        await packBundle(folder, artifacts[nodeArtifactName]);
        return await sealCandidate(folder);
    } catch (error) {
        try { await rm(folder, { recursive: true, force: true }); }
        catch (cleanup) { throw new AggregateError([error, cleanup], "Release preparation and cleanup failed.", { cause: cleanup }); }
        throw error;
    }
}

if (isEntryPoint(import.meta.url)) {
    const [, , directory] = process.argv;
    if (!directory) { throw new Error("Usage: node tools/prepare-candidate.mjs <new-directory>"); }
    process.stdout.write(`${await prepareCandidate(path.resolve(directory))}\n`);
}
