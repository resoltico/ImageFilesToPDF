/* Build-only metadata and standalone artifact rendering. */
import { createHash } from "node:crypto";
import { Buffer } from "node:buffer";
import { readFile, readdir } from "node:fs/promises";
import path from "node:path";
import { renderBanner, readMetadata } from "./banner.mjs";
import { checkCompiledDependencies, MANIFEST } from "./dependency-rules.mjs";
import { scopedBundle, nodeBundle } from "./scoped-bundle.mjs";
import { root } from "./repository.mjs";
import { parseScript } from "./javascript.mjs";
import { artifactName, manifestPath, nodeArtifactName } from "./artifact-files.mjs";
import { guardedBundle } from "./node-boot.mjs";
import { FINDER_UI_FIELD } from "./embedded-engine.mjs";

const HASH_PREFIX_LENGTH = 12;
const WIRE_PAIRING = "finder-wire/2";
const ENGINE_DEFINE = "globalThis.iftpEmbeddedEngine";
const UI_DEFINE = "globalThis.iftpEmbeddedFinderUI";
const LAUNCHER_ENTRY = "src/entry.js";
const UI_ENTRY = "src/finder/ui-entry.js";
const SHARED_FRAME_SIZE = "src/finder-wire/frame-size.js";

export { MINIMUM_MACOS } from "./finder-floor.mjs";
import { MINIMUM_MACOS } from "./finder-floor.mjs";
export const ECMASCRIPT_TARGET = 2022;
export { artifactName, nodeArtifactName, nodeArtifactPath, artifactPath, manifestPath } from "./artifact-files.mjs";

export async function sourceFiles(directory = "src", base = root) {
    const entries = await readdir(path.join(base, directory), { withFileTypes: true });
    const found = await Promise.all(entries.map((entry) => {
        const file = `${directory}/${entry.name}`;
        if (entry.isDirectory()) { return sourceFiles(file, base); }
        if (file.endsWith(".js")) { return [file]; }
        if (/\.(?:[cm][jt]s|[jt]sx?)$/iu.test(file)) {
            throw new Error(`${file}: production source files must use the .js extension`);
        }
        return [];
    }));
    return found.flat().sort();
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

function embeddedDefinition(name, value) {
    return { [name]: JSON.stringify(value) };
}

function isFinderUI(file) {
    return file === UI_ENTRY || file.startsWith("src/finder/quick-action/");
}

export async function renderArtifacts(base = root) {
    const files = await sourceFiles("src", base);
    const manifest = JSON.parse(await readFile(path.join(base, MANIFEST), "utf8"));
    const minimumNode = manifest.engines.node.slice(">=".length);
    // The pairing identity covers the source tree before either bundle embeds it.
    const sources = await Promise.all(files.map(async (file) => [file, await readFile(path.join(base, file), "utf8")]));
    const identity = `${WIRE_PAIRING}/${digestOf(JSON.stringify(sources))}`;
    const definitions = { "globalThis.iftpWireIdentity": JSON.stringify(identity) };
    const [meta, node, engine] = await Promise.all([
        readMetadata((relative) => readFile(path.join(base, relative), "utf8"), MINIMUM_MACOS),
        nodeBundle("src/cli/entry.js", base, minimumNode, definitions),
        nodeBundle("src/serve/entry.js", base, minimumNode, definitions)
    ]);
    const engineBundle = { filename: `engine-${meta.version}-${createHash("sha256").update(engine.source).digest("hex").slice(0, HASH_PREFIX_LENGTH)}.cjs`, source: engine.source, identity };
    const ui = await scopedBundle(UI_ENTRY, base, embeddedDefinition(ENGINE_DEFINE, engineBundle));
    const jxa = await scopedBundle(LAUNCHER_ENTRY, base, embeddedDefinition(UI_DEFINE, { [FINDER_UI_FIELD]: ui.source }));
    checkCompiledDependencies(jxa.edges, `<define:${UI_DEFINE}>`);
    checkCompiledDependencies(ui.edges, `<define:${ENGINE_DEFINE}>`);
    checkCompiledDependencies([...node.edges, ...engine.edges]);
    assertSourceDiscovery(files, [...jxa.inputs, ...ui.inputs, ...node.inputs, ...engine.inputs]);
    if (jxa.inputs.some((file) => isFinderUI(file) || (file.startsWith("src/finder-wire/") && file !== SHARED_FRAME_SIZE)) ||
        ui.inputs.includes(LAUNCHER_ENTRY) ||
        [...node.inputs, ...engine.inputs].some((file) => file.startsWith("src/finder/") || file === LAUNCHER_ENTRY) ||
        node.inputs.some((file) => file.startsWith("src/serve/")) || engine.inputs.includes("src/cli/entry.js")) {
        throw new Error("an artifact includes the other runtime's adapter");
    }
    const finderInputs = new Set([...jxa.inputs, ...ui.inputs].filter((file) => file.startsWith("src/")));
    await Promise.all([...finderInputs].map(async (file) => {
        try {
            parseScript(await readFile(path.join(base, file), "utf8"), ECMASCRIPT_TARGET);
        } catch (error) {
            throw new Error(`${file}: Finder source exceeds ES${ECMASCRIPT_TARGET}`, { cause: error });
        }
    }));
    const finderRuntime = `Requires macOS ${meta.minimumMacos} or later, Node.js ${minimumNode} or later, and libvips. See README.md for installation.`;
    return {
        [artifactName]: `${renderBanner(meta, finderRuntime)}\n\n${jxa.source}`,
        [nodeArtifactName]: `#!/usr/bin/env node\n${renderBanner(meta, `Requires Node.js ${minimumNode} or later and libvips. See HEADLESS.md for setup.`)}\n\n${guardedBundle(node.source, minimumNode, base, identity)}`
    };
}

export async function renderRelease() { return (await renderArtifacts())[artifactName]; }

export function renderManifest(artifacts) {
    return Object.entries(artifacts).map(([name, source]) => `${digestOf(source)}  ${name}\n`).join("");
}

/** Reproduce committed artifacts and return the exact bytes that passed comparison. */
export async function checkedArtifacts() {
    const artifacts = await renderArtifacts();
    const directory = path.dirname(manifestPath);
    const expected = [...Object.keys(artifacts), path.basename(manifestPath)].sort();
    const found = (await readdir(directory)).sort();
    if (JSON.stringify(found) !== JSON.stringify(expected)) {
        throw new Error(`Unexpected distribution files: ${found.join(", ")}`);
    }
    for (const [name, source] of Object.entries(artifacts)) {
        if (!Buffer.from(source, "utf8").equals(await readFile(path.join(directory, name)))) {
            throw new Error(`dist/${name} is stale. Run npm run build and commit the result.`);
        }
    }
    if (!Buffer.from(renderManifest(artifacts), "utf8").equals(await readFile(manifestPath))) {
        throw new Error("dist checksum manifest is stale");
    }
    return artifacts;
}
