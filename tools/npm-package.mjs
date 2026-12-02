/*
 * The npm package of the command-line interface.
 *
 * package.json is the private development manifest and owns the name, version,
 * licence, author, addresses and Node floor. The publish manifest is derived
 * from it here, so nothing in the package is maintained by hand, and the
 * package is assembled from committed files at pack time instead of keeping a
 * second copy of the CLI artifact in the checkout.
 *
 * Usage: node tools/npm-package.mjs <output-directory>
 * Prints the path of the packed tarball.
 */
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { copyFile, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { nodeArtifactName, nodeArtifactPath } from "./release.mjs";
import { root } from "./repository.mjs";

const JSON_INDENT = 2;
const USER_ARGUMENT_START = 2;

// Files the package carries besides its manifest; npm adds README and LICENSE itself.
export const PACKAGE_FILES = Object.freeze([nodeArtifactName, "LICENSE", "README.md"]);

export function renderPackageManifest(development) {
    return {
        name: development.name,
        version: development.version,
        description: development.description,
        license: development.license,
        author: development.author,
        homepage: development.homepage,
        repository: development.repository,
        bugs: { url: `${development.homepage}/issues` },
        bin: { [development.name]: nodeArtifactName },
        files: [nodeArtifactName],
        engines: { node: development.engines.node }
    };
}

export async function stagePackage(directory, base = root) {
    const development = JSON.parse(await readFile(path.join(base, "package.json"), "utf8"));
    const manifest = renderPackageManifest(development);
    await writeFile(path.join(directory, "package.json"), `${JSON.stringify(manifest, null, JSON_INDENT)}\n`, "utf8");
    await copyFile(nodeArtifactPath, path.join(directory, nodeArtifactName));
    await copyFile(path.join(base, "LICENSE"), path.join(directory, "LICENSE"));
    await copyFile(path.join(base, "README.md"), path.join(directory, "README.md"));
    return manifest;
}

const NPM_ENTRY = "node_modules/npm/bin/npm-cli.js";

function npmAtGlobalPrefix(directory) {
    // Node's bundled npm.cmd delegates to npm at the configured global prefix when present.
    const prefixScript = path.join(path.dirname(path.join(directory, NPM_ENTRY)), "npm-prefix.js");
    if (!existsSync(prefixScript)) { return null; }
    const prefix = execFileSync(process.execPath, [prefixScript], { encoding: "utf8" }).trim();
    return path.isAbsolute(prefix) ? path.join(prefix, NPM_ENTRY) : null;
}

function windowsNpmEntry(searchPath) {
    // The Node distribution and npm's local prefix use different shim layouts.
    const directories = searchPath.split(path.delimiter).map((entry) => entry.replace(/^"(?<directory>.*)"$/u, "$<directory>")).filter(Boolean);
    const directory = directories.find((entry) => existsSync(path.join(entry, "npm.cmd")));
    const entry = directory && [npmAtGlobalPrefix(directory), path.resolve(directory, NPM_ENTRY),
        path.resolve(directory, "../npm/bin/npm-cli.js")].find((candidate) => candidate && existsSync(candidate));
    if (!entry) { throw new Error("Could not locate npm-cli.js for npm.cmd. Put the pinned npm shim on PATH or set npm_execpath to its npm-cli.js."); }
    return entry;
}

function packWithNpm(args, cwd) {
    const entry = process.env.npm_execpath || (process.platform === "win32" ? windowsNpmEntry(process.env.PATH ?? "") : "");
    const options = { cwd, encoding: "utf8" };
    return entry ? execFileSync(process.execPath, [path.resolve(entry), ...args], options) : execFileSync("npm", args, options);
}

/** npm pack writes fixed timestamps, so the same inputs and npm version give the same bytes. */
export async function packPackage(destination, { dryRun = false } = {}) {
    const staging = await mkdtemp(path.join(os.tmpdir(), "iftp-npm-package-"));
    try {
        const manifest = await stagePackage(staging);
        const args = ["pack", "--json", "--ignore-scripts", `--pack-destination=${destination}`, ...(dryRun ? ["--dry-run"] : [])];
        // npm 12 (the repository pin) keys the report by package name.
        const report = JSON.parse(packWithNpm(args, staging))[manifest.name];
        return { report, tarball: path.join(destination, report.filename) };
    } finally {
        await rm(staging, { recursive: true, force: true });
    }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
    const [destination] = process.argv.slice(USER_ARGUMENT_START);
    if (!destination) { throw new Error("Usage: node tools/npm-package.mjs <output-directory>"); }
    const { tarball } = await packPackage(path.resolve(destination));
    process.stdout.write(`${tarball}\n`);
}
