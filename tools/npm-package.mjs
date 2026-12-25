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
import { copyFile, mkdir, mkdtemp, readFile, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { nodeArtifactName } from "./artifact-files.mjs";
import { isEntryPoint, root } from "./repository.mjs";
import { checkedArtifacts } from "./release.mjs";
import { runSelectedNpm } from "./selected-npm.mjs";

const JSON_INDENT = 2;
const USER_ARGUMENT_START = 2;

// Files the package carries besides its manifest; npm adds README and LICENSE itself.
const GUIDES = ["HEADLESS.md", "SECURITY.md", "README.md", "QA.md", "INSTALL.txt"];
const EXAMPLES = ["combined.request.json", "separate.request.json", "beside-sources.request.json", "custom-paper.settings.json"]
    .map((name) => `examples/${name}`);
const DOC_FILES = [...GUIDES, ...EXAMPLES];

export const PACKAGE_FILES = Object.freeze([nodeArtifactName, "LICENSE", "README.md", ...DOC_FILES.map((file) => `docs/${file}`)]);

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
        files: [nodeArtifactName, "docs"],
        engines: { node: development.engines.node }
    };
}

async function stageGuides(directory, { homepage, version }) {
    await mkdir(path.join(directory, "docs", "examples"), { recursive: true });
    await Promise.all(DOC_FILES.map(async (file) => {
        const original = await readFile(path.join(root, file), "utf8");
        const contents = original.replace(/\]\((?<target>[.#\w][^)]+)\)/gu, (link, target) => {
            const [filePath] = target.split("#");
            if (filePath === "LICENSE") { return `](../${target})`; }
            if (!filePath || /^[a-z]+:/iu.test(target) || DOC_FILES.includes(filePath)) { return link; }
            return `](${homepage}/blob/v${version}/${target})`;
        });
        await writeFile(path.join(directory, "docs", file), contents, "utf8");
    }));
}

async function stagePackage(directory, bundle) {
    const development = JSON.parse(await readFile(path.join(root, "package.json"), "utf8"));
    const manifest = renderPackageManifest(development);
    await writeFile(path.join(directory, "package.json"), `${JSON.stringify(manifest, null, JSON_INDENT)}\n`, "utf8");
    await writeFile(path.join(directory, nodeArtifactName), bundle, "utf8");
    await copyFile(path.join(root, "LICENSE"), path.join(directory, "LICENSE"));
    await stageGuides(directory, manifest);
    const guide = `# Image Files to PDF

Convert images to PDF on macOS, Linux, and Windows. Conversion requires Node.js
${manifest.engines.node} and libvips with ICC color management. Put the
native tools on PATH. The command-line guide lists the required versions and
the tools needed for advisory planning.

Run \`image-files-to-pdf --help\` for the installed version's options and \`image-files-to-pdf --version\` for its version.

\`\`\`sh
image-files-to-pdf convert --output photos.pdf -- front.jpg back.png
\`\`\`

See the [command line guide](docs/HEADLESS.md) and [file safety policy](docs/SECURITY.md).
`;
    await writeFile(path.join(directory, "README.md"), guide, "utf8");
    return { manifest, npmVersion: development.packageManager.replace(/^npm@/u, "") };
}

// The release workflow owns the canonical packer. Gzip bytes also depend on its Node runtime and zlib.
const PACK_REPORT_ERROR = "Unrecognized npm pack report. Run packaging with the pinned npm executable and check npm_execpath.";

function parsePackOutput(output) {
    try { return JSON.parse(output); }
    catch (cause) { throw new Error(PACK_REPORT_ERROR, { cause }); }
}

function packReport(output, manifest) {
    const report = parsePackOutput(output)?.[manifest.name];
    if (report?.filename !== `${manifest.name}-${manifest.version}.tgz` || !Array.isArray(report.files)) { throw new Error(PACK_REPORT_ERROR); }
    return report;
}

/** Prepare and verify npm's output before placing it in the destination. */
export async function packBundle(destination, bundle, { dryRun = false } = {}) {
    const output = path.resolve(destination);
    const staging = await mkdtemp(path.join(output, ".iftp-npm-package-"));
    try {
        const { manifest, npmVersion } = await stagePackage(staging, bundle);
        const selected = runSelectedNpm(["--version"], staging).trim();
        if (selected !== npmVersion) {
            throw new Error(`Packaging requires npm ${npmVersion}. The selected executable reported npm ${selected}. Check npm_execpath and PATH.`);
        }
        const args = ["pack", "--json", "--ignore-scripts", `--pack-destination=${staging}`, ...(dryRun ? ["--dry-run"] : [])];
        // npm 12 (the repository pin) keys the report by package name.
        const report = packReport(runSelectedNpm(args, staging), manifest);
        const tarball = path.join(output, report.filename);
        if (!dryRun) { await rename(path.join(staging, report.filename), tarball); }
        return { report, tarball };
    } finally {
        await rm(staging, { recursive: true, force: true });
    }
}

export async function packPackage(destination, { dryRun = false } = {}) {
    const artifacts = await checkedArtifacts();
    return packBundle(destination, artifacts[nodeArtifactName], { dryRun });
}

if (isEntryPoint(import.meta.url)) {
    const [destination] = process.argv.slice(USER_ARGUMENT_START);
    if (!destination) { throw new Error("Usage: node tools/npm-package.mjs <output-directory>"); }
    const { tarball } = await packPackage(path.resolve(destination));
    process.stdout.write(`${tarball}\n`);
}
