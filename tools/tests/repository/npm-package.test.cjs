"use strict";
const assert = require("node:assert/strict");
const test = require("node:test");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const development = require("../../../package.json");

test("the npm package holds exactly the CLI, licence, README and derived manifest", async () => {
    const { packPackage, PACKAGE_FILES } = await import("../../../tools/npm-package.mjs");
    using destination = fs.mkdtempDisposableSync(path.join(os.tmpdir(), "iftp-npm-pack-"));
    const { report } = await packPackage(destination.path, { dryRun: true });
    assert.equal(report.name, development.name);
    assert.equal(report.version, development.version);
    assert.deepEqual(report.files.map((file) => file.path).sort(), [...PACKAGE_FILES, "package.json"].sort());
    const executable = report.files.find((file) => file.path === "Image-Files-to-PDF.cjs");
    assert.equal(executable.size, fs.statSync(path.join(__dirname, "../../../dist/Image-Files-to-PDF.cjs")).size);
    assert.deepEqual(fs.readdirSync(destination.path), [], "a dry run writes no tarball");
});

test("one prepared candidate verifies exactly the bytes packaged and rejects replacements", async () => {
    const { prepareCandidate, verifyCandidate } = await import("../../release-candidate.mjs");
    const { execFileSync } = require("node:child_process");
    using destination = fs.mkdtempDisposableSync(path.join(os.tmpdir(), "iftp-candidate-"));
    const candidate = path.join(destination.path, "release");
    const digest = await prepareCandidate(candidate);
    await verifyCandidate(candidate, digest);
    const tarball = path.join(candidate, `${development.name}-${development.version}.tgz`);
    const bytes = (file) => execFileSync("tar", ["-xOf", tarball, `package/${file}`]);
    assert.deepEqual(bytes("Image-Files-to-PDF.cjs"), fs.readFileSync(path.join(candidate, "Image-Files-to-PDF.cjs")));
    assert.deepEqual(bytes("LICENSE"), fs.readFileSync(path.join(candidate, "LICENSE")));
    assert.deepEqual(bytes("README.md"), fs.readFileSync(path.join(__dirname, "../../../README.md")));
    assert.equal(JSON.parse(bytes("package.json")).version, development.version);
    await assert.rejects(() => verifyCandidate(candidate, "0".repeat(64)), /do not match the prepared candidate/u);
    fs.appendFileSync(tarball, "replacement");
    await assert.rejects(() => verifyCandidate(candidate, digest), /do not match the prepared candidate/u);
});
