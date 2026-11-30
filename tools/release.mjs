/* Build-only metadata and standalone artifact rendering. */
import { createHash } from "node:crypto";
import { readFile, readdir } from "node:fs/promises";
import path from "node:path";
import { renderBanner, readMetadata } from "./banner.mjs";
import { checkCompiledDependencies, MANIFEST } from "./dependency-rules.mjs";
import { scopedBundle, nodeBundle } from "./scoped-bundle.mjs";
import { root } from "./repository.mjs";
import product from "../src/core/product.js";
import { guardedBundle } from "./node-boot.mjs";

const HASH_PREFIX_LENGTH = 12;
const ENGINE_DEFINE = "globalThis.iftpEmbeddedEngine";

export { MINIMUM_MACOS } from "./finder-floor.mjs";
import { MINIMUM_MACOS } from "./finder-floor.mjs";
export const ECMASCRIPT_TARGET = 2022;
export const artifactName = "Image-Files-to-PDF.jxa";
export const nodeArtifactName = "Image-Files-to-PDF.cjs";
export const nodeArtifactPath = path.join(root, "dist", nodeArtifactName);
export const artifactPath = path.join(root, "dist", artifactName);
export const manifestPath = path.join(root, "dist", "SHA256SUMS");

export async function sourceFiles(directory = "src", base = root) {
    const entries = await readdir(path.join(base, directory), { withFileTypes: true });
    const found = await Promise.all(entries.map((entry) => entry.isDirectory()
        ? sourceFiles(`${directory}/${entry.name}`, base)
        : [`${directory}/${entry.name}`]));
    return found.flat().filter((file) => file.endsWith(".js")).sort();
}

export function assertSourceDiscovery(files, inputs) {
    const omitted = files.filter((file) => !inputs.includes(file));
    if (omitted.length > 0) {
        throw new Error(`unbundled source: ${omitted.join(", ")}`);
    }
}

export function digestOf(release) {
    return createHash("sha256").update(release).digest("hex");
}

export async function renderArtifacts(base = root) {
    const files = await sourceFiles("src", base);
    // The pairing identity covers the source tree before either bundle embeds it.
    const identity = digestOf(JSON.stringify(await Promise.all(files.map(async (file) =>
        [file, await readFile(path.join(base, file), "utf8")]))));
    const definitions = { "globalThis.iftpWireIdentity": JSON.stringify(identity) };
    const [meta, node, engine] = await Promise.all([
        readMetadata((relative) => readFile(path.join(base, relative), "utf8"), MINIMUM_MACOS),
        nodeBundle("src/cli/entry.js", base, product.MINIMUM_NODE_VERSION),
        nodeBundle("src/serve/entry.js", base, product.MINIMUM_NODE_VERSION, definitions)
    ]);
    const engineBundle = { filename: `engine-${meta.version}-${createHash("sha256").update(engine.source).digest("hex").slice(0, HASH_PREFIX_LENGTH)}.cjs`, source: engine.source, identity };
    const jxa = await scopedBundle("src/entry.js", base, { [ENGINE_DEFINE]: JSON.stringify(engineBundle) });
    checkCompiledDependencies(jxa.edges, `<define:${ENGINE_DEFINE}>`);
    checkCompiledDependencies([...node.edges, ...engine.edges]);
    assertSourceDiscovery(files, [...jxa.inputs, ...node.inputs, ...engine.inputs]);
    if (jxa.inputs.some((file) => !file.startsWith("src/core/") && !file.startsWith("src/finder/") && file !== "src/entry.js" && file !== MANIFEST && file !== `<define:${ENGINE_DEFINE}>`) ||
        [...node.inputs, ...engine.inputs].some((file) => file.startsWith("src/finder/") || file === "src/entry.js") ||
        node.inputs.some((file) => file.startsWith("src/serve/")) || engine.inputs.includes("src/cli/entry.js")) {
        throw new Error("an artifact includes the other runtime's adapter");
    }
    const finderRuntime = `Requires macOS ${meta.minimumMacos} or later, Node.js ${product.MINIMUM_NODE_VERSION} or later, libvips and pdfcpu. See README.md for installation.`;
    return {
        [artifactName]: `${renderBanner(meta, finderRuntime)}\n\n${jxa.source}`,
        [nodeArtifactName]: `#!/usr/bin/env node\n${renderBanner(meta, `Requires Node.js ${product.MINIMUM_NODE_VERSION} or later, libvips and pdfcpu. See HEADLESS.md for setup.`)}\n\n${guardedBundle(node.source)}`
    };
}

export async function renderRelease() { return (await renderArtifacts())[artifactName]; }

export function renderManifest(artifacts) {
    return Object.entries(artifacts).map(([name, source]) => `${digestOf(source)}  ${name}\n`).join("");
}
