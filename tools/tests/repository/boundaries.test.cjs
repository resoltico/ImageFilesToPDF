"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { appendFile, cp, mkdtemp, rm } = require("node:fs/promises");
const { tmpdir } = require("node:os");
const { join, resolve } = require("node:path");

test("production sources keep native globals and dynamic loads within their declared boundaries", async () => {
    const { checkBoundaries } = await import("../../../tools/lint/boundaries.mjs");
    await checkBoundaries();
});

for (const [file, required, edge] of [
    ["src/cli/entry.js", "../serve/serve.js", "src/serve/serve.js"],
    ["src/application/workflow.js", "../backend/conversion.js", "src/backend/conversion.js"]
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
            await assert.rejects(() => renderArtifacts(folder),
                (error) => error.message === `${file}: forbidden dependency ${edge}`);
        } finally { await rm(folder, { recursive: true, force: true }); }
    });
}
