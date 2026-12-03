/* Compare the files already in the checkout with a fresh build in memory. */
import { spawnSync } from "node:child_process";
import { readFile, readdir } from "node:fs/promises";
import path from "node:path";
import { ECMASCRIPT_TARGET, artifactName, nodeArtifactName, manifestPath, renderManifest, renderArtifacts } from "./release.mjs";

import { embeddedEngineIn } from "./embedded-engine.mjs";
import product from "../src/core/product.js";

const artifacts = await renderArtifacts();
const dist = path.dirname(manifestPath);
const expected = [...Object.keys(artifacts), path.basename(manifestPath)].sort();
const found = (await readdir(dist)).sort();
if (JSON.stringify(found) !== JSON.stringify(expected)) { throw new Error(`Unexpected distribution files: ${found.join(", ")}`); }
for (const [name, source] of Object.entries(artifacts)) {
    if (await readFile(path.join(dist, name), "utf8") !== source) {
        throw new Error(`dist/${name} is stale. Run npm run build and commit the result.`);
    }
}
const manifest = renderManifest(artifacts);
if (await readFile(manifestPath, "utf8") !== manifest) { throw new Error("dist checksum manifest is stale"); }
const options = { encoding: "utf8", timeout: 5000 };
const cli = spawnSync(process.execPath, [path.join(dist, nodeArtifactName), "--version"], options);
if (cli.status !== 0 || cli.stdout.trim() !== `${product.APP_NAME} ${product.VERSION}`) {
    throw new Error(`The CLI artifact failed to launch: ${cli.error ?? cli.stderr}`);
}
const engine = embeddedEngineIn(artifacts[artifactName], ECMASCRIPT_TARGET);
if (!engine) { throw new Error("The Finder artifact has no embedded engine."); }
// The engine sends its identity before it reads stdin. An empty input is a protocol failure.
const peer = spawnSync(process.execPath, ["-", "--serve"], { ...options, input: engine.source });
const hello = JSON.parse(peer.stdout.trim());
if (peer.status !== 1 || hello.type !== "hello" || hello.identity !== engine.identity || hello.version !== product.VERSION) {
    throw new Error(`The embedded engine failed to pair: ${peer.error ?? peer.stderr}`);
}
process.stdout.write(manifest);
