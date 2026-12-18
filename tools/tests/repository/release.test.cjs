"use strict";
const assert = require("node:assert/strict");
const test = require("node:test");
const { readFile } = require("node:fs/promises");

// The banner names the version package.json declares; the consistency gate keeps the other declarations in agreement.
const { engines, version } = require("../../../package.json");
const minimumNode = engines.node.slice(">=".length);

function checkBanner(release) {
    assert.ok(release.startsWith(`/*\n * Image Files to PDF ${version}\n`), "the banner names the declared version");
    assert.match(release, /SPDX-License-Identifier: AGPL-3\.0-only/u);
    assert.match(release, /Corresponding Source: https:\/\/github\.com\/resoltico\/ImageFilesToPDF/u);
    assert.ok(release.includes(`Requires macOS 13.5 or later, Node.js ${minimumNode} or later`));
}

test("artifact is standalone, scoped, licensed, deterministic, and current", async () => {
    const { renderArtifacts, artifactName, nodeArtifactName, nodeArtifactPath, artifactPath, manifestPath, renderManifest } = await import("../../../tools/release.mjs");
    const { parseScript } = await import("../../../tools/javascript.mjs");
    const { embeddedFinderUIIn, embeddedEngineIn } = await import("../../../tools/embedded-engine.mjs");
    const artifacts = await renderArtifacts();
    const release = artifacts[artifactName];
    checkBanner(release);
    const ui = embeddedFinderUIIn(release, 2022);
    assert.ok(ui);
    for (const program of [release, ui.source]) {
        const tree = parseScript(program, 2022);
        assert.ok(tree.body.some((node) => node.type === "FunctionDeclaration" && node.id.name === "run"));
    }
    assert.ok(embeddedEngineIn(release, 2022));
    assert.deepEqual(await renderArtifacts(), artifacts);
    assert.equal(await readFile(nodeArtifactPath, "utf8"), artifacts[nodeArtifactName]);
    assert.match(artifacts[nodeArtifactName], /^#!\/usr\/bin\/env node\n/u);
    assert.ok(artifacts[nodeArtifactName].includes(`Requires Node.js ${minimumNode} or later`));
    const { MINIMUM_NODE_VERSION } = require("../../../src/core/product.js");
    assert.equal(engines.node, `>=${MINIMUM_NODE_VERSION}`);
    assert.equal(await readFile(artifactPath, "utf8"), release);
    assert.equal(await readFile(manifestPath, "utf8"), renderManifest(artifacts));
});
