"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { appendFile, cp, mkdtemp, readFile, rm, writeFile } = require("node:fs/promises");
const { tmpdir } = require("node:os");
const { join, resolve } = require("node:path");

test("production sources keep native globals and dynamic loads within their declared boundaries", async () => {
    const { checkBoundaries } = await import("../../../tools/lint/boundaries.mjs");
    await checkBoundaries();
});

for (const [file, required, edge] of [
    ["src/cli/entry.js", "../serve/serve.js", "src/serve/serve.js"],
    ["src/application/workflow.js", "../backend/conversion.js", "src/backend/conversion.js"],
    ["src/finder/launch.js", "./quick-action/main.js", "src/finder/quick-action/main.js"]
]) {
    test(`the production artifact builder discovers and rejects ${file} importing ${edge}`, async () => {
        const { renderArtifacts } = await import("../../../tools/release.mjs");
        const root = resolve(__dirname, "../../..");
        const folder = await mkdtemp(join(tmpdir(), "iftp-forbidden-import-"));
        try {
            await Promise.all(["src", "package.json", "LICENSE"].map((entry) =>
                cp(join(root, entry), join(folder, entry), { recursive: true })));
            await renderArtifacts(folder);
            await appendFile(join(folder, file), `\nrequire("${required}");\n`);
            const refusal = file === "src/finder/launch.js" ? "forbidden Finder interface dependency" : "forbidden dependency";
            await assert.rejects(() => renderArtifacts(folder),
                (error) => error.message === `${file}: ${refusal} ${edge}`);
        } finally { await rm(folder, { recursive: true, force: true }); }
    });
}

test("late built-ins are checked only in code reachable in the Finder artifact", async () => {
    const { artifactName, renderArtifacts } = await import("../../../tools/release.mjs");
    const { checkLanguageTarget } = await import("../../../tools/lint/language-target.mjs");
    const root = resolve(__dirname, "../../..");
    const folder = await mkdtemp(join(tmpdir(), "iftp-finder-floor-"));
    try {
        await Promise.all(["src", "package.json", "LICENSE"].map((entry) =>
            cp(join(root, entry), join(folder, entry), { recursive: true })));
        const render = async () => (await renderArtifacts(folder))[artifactName];
        await appendFile(join(folder, "src/application/workflow.js"), '\nPromise["withResolvers"]();\n');
        await checkLanguageTarget(render);
        await appendFile(join(folder, "src/finder/ui-entry.js"), '\nPromise["withResolvers"]();\n');
        await assert.rejects(() => checkLanguageTarget(render), /Promise\.withResolvers\( requires Safari/u);
    } finally { await rm(folder, { recursive: true, force: true }); }
});

test("the alternate source compiler uses its own version and Node floor in the launcher and its refusal", async () => {
    const { artifactName, nodeArtifactName, renderArtifacts } = await import("../../../tools/release.mjs");
    const root = resolve(__dirname, "../../..");
    const folder = await mkdtemp(join(tmpdir(), "iftp-source-floor-"));
    try {
        await Promise.all(["src", "package.json", "LICENSE"].map((entry) =>
            cp(join(root, entry), join(folder, entry), { recursive: true })));
        const manifestFile = join(folder, "package.json");
        const manifest = JSON.parse(await readFile(manifestFile, "utf8"));
        manifest.engines.node = ">=27.3.8";
        manifest.version = "8.9.0";
        await writeFile(manifestFile, JSON.stringify(manifest));
        const artifacts = await renderArtifacts(folder);
        assert.match(artifacts[artifactName], /Node\.js 27\.3\.8 or later/u);
        assert.match(artifacts[nodeArtifactName], /const MINIMUM_NODE_VERSION = "27\.3\.8"/u);
        assert.match(artifacts[nodeArtifactName], /Requires Node\.js 27\.3\.8 or later/u);
        assert.match(artifacts[nodeArtifactName], /"toolVersion":"8\.9\.0","operation":"plan"/u);
    } finally { await rm(folder, { recursive: true, force: true }); }
});
