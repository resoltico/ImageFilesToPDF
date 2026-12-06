"use strict";

const assert = require("node:assert/strict");
const { Buffer } = require("node:buffer");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const { pathToFileURL } = require("node:url");
const { spawnSync, execFileSync } = require("node:child_process");
const { pngFixtures } = require("../../integration/lib/png-fixtures.cjs");

const CLI = path.resolve(process.env.IFTP_TEST_CLI ?? path.resolve(__dirname, "../../../dist/Image-Files-to-PDF.cjs"));
const TIMEOUT = 30000;

function area(context) {
    const scratch = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "iftp-human-")));
    context.after(() => fs.rmSync(scratch, { recursive: true, force: true }));
    const root = path.join(scratch, "case");
    const home = path.join(scratch, "home");
    fs.mkdirSync(root);
    fs.mkdirSync(home);
    const env = { ...process.env, HOME: home, USERPROFILE: home, LOCALAPPDATA: home,
        XDG_STATE_HOME: home, XDG_CONFIG_HOME: home };
    return { root, home, env };
}

function cli(env, ...args) {
    const run = spawnSync(process.execPath, [CLI, ...args], { env, encoding: "utf8", timeout: TIMEOUT });
    assert.ifError(run.error);
    assert.equal(run.signal, null);
    return run;
}

function image(directory, name) {
    const file = path.join(directory, name);
    fs.writeFileSync(file, pngFixtures().still);
    return file;
}

test("the built CLI reports an automatic collision before it publishes under the verified numbered name", (context) => {
    const { root, env } = area(context);
    const source = image(root, "page.png");
    const held = path.join(root, "page.pdf");
    const numbered = path.join(root, "page 2.pdf");
    fs.writeFileSync(held, "occupied");
    const request = path.join(root, "request.json");
    fs.writeFileSync(request, JSON.stringify({ schemaVersion: 2, contract: "image-files-to-pdf/request/destination", inputs: [source], destination: { kind: "beside-sources", mode: "combined" } }));
    const preview = cli(env, "machine", "plan", "--request", request);
    assert.equal(preview.status, 0, preview.stderr);
    assert.deepEqual(JSON.parse(preview.stdout).plan.documents[0].target, { kind: "automatic", path: held, occupancy: "occupied", claimHint: "unknown" });
    assert.ok(!fs.existsSync(numbered));
    const converted = cli(env, "machine", "convert", "--request", request);
    assert.equal(converted.status, 0, converted.stdout + converted.stderr);
    assert.equal(JSON.parse(converted.stdout).documents[0].output, numbered);
    assert.equal(fs.readFileSync(held, "utf8"), "occupied");
    execFileSync("qpdf", ["--check", numbered]);
});

test("source and destination ancestor links resolve while a selected source link is refused", (context) => {
    const { root, env } = area(context);
    const physical = path.join(root, "photos");
    const output = path.join(root, "output");
    const inputAlias = path.join(root, "photos-alias");
    const outputAlias = path.join(root, "output-alias");
    for (const directory of [physical, output]) { fs.mkdirSync(directory); }
    const type = process.platform === "win32" ? "junction" : "dir";
    fs.symlinkSync(physical, inputAlias, type);
    fs.symlinkSync(output, outputAlias, type);
    const source = image(physical, "photo.png");
    const request = path.join(root, "request.json");
    const specification = { schemaVersion: 2, contract: "image-files-to-pdf/request/destination",
        destination: { kind: "directory", path: outputAlias }, inputs: [path.join(inputAlias, "photo.png")] };
    fs.writeFileSync(request, JSON.stringify(specification));
    const plan = cli(env, "machine", "plan", "--request", request);
    assert.equal(plan.status, 0, plan.stdout + plan.stderr);
    const [estimated] = JSON.parse(plan.stdout).plan.documents;
    assert.deepEqual([path.normalize(estimated.sources[0]), path.normalize(estimated.target.path)], [source, path.join(output, "photo.pdf")]);
    const saved = cli(env, "machine", "convert", "--request", request);
    assert.equal(saved.status, 0, saved.stdout + saved.stderr);
    assert.equal(path.normalize(JSON.parse(saved.stdout).documents[0].output), path.join(output, "photo.pdf"));
    fs.writeFileSync(request, JSON.stringify({ ...specification, inputs: [inputAlias, "invalid\0.png"] }));
    const refused = cli(env, "machine", "plan", "--request", request);
    assert.equal(refused.status, 1, refused.stdout + refused.stderr);
    assert.deepEqual(JSON.parse(refused.stdout).rejected.map(({ code }) => code).sort(), ["invalid-path-characters", "link"]);
});

test("valid replacement-character names round-trip through directory, file URL and strict JSON inputs", (context) => {
    const { root, env } = area(context);
    const album = path.join(root, "album");
    fs.mkdirSync(album);
    const source = image(album, "photo-\uFFFD.png");
    const destination = path.join(root, "output-\uFFFD.pdf");
    const request = path.join(root, "request.json");
    for (const input of [album, pathToFileURL(source).href, source]) {
        fs.writeFileSync(request, JSON.stringify({ schemaVersion: 2, contract: "image-files-to-pdf/request/destination", inputs: [input], destination: { kind: "file", path: destination } }));
        const run = cli(env, "machine", "plan", "--request", request);
        assert.equal(run.status, 0, run.stdout + run.stderr);
        assert.deepEqual(JSON.parse(run.stdout).plan.documents[0], {
            sources: [source], target: { kind: "exact-file", path: destination, occupancy: "available", claimHint: "unknown" }
        });
    }
    const ambiguous = cli(env, "plan", "--beside-sources", source);
    assert.equal(ambiguous.status, 1, ambiguous.stdout + ambiguous.stderr);
    assert.match(ambiguous.stderr, /lossy filename text/u);
    const run = cli(env, "convert", "--output", pathToFileURL(destination).href, pathToFileURL(source).href);
    assert.equal(run.status, 0, run.stdout + run.stderr);
    assert.ok(fs.readdirSync(root).includes("output-\uFFFD.pdf"));
    execFileSync("qpdf", ["--check", destination]);
});

test("Linux refuses undecodable siblings visibly and partial conversion selects only verified names", { skip: process.platform !== "linux" }, (context) => {
    const { root, env } = area(context);
    const album = path.join(root, "album");
    fs.mkdirSync(album);
    const source = image(album, "photo-\uFFFD.png");
    const undecodable = Buffer.concat([Buffer.from(`${album}/photo-`), Buffer.from([255]), Buffer.from(".png")]);
    fs.writeFileSync(undecodable, pngFixtures().still);
    try {
        const destination = path.join(album, "output.pdf");
        const request = path.join(root, "request.json");
        const value = { schemaVersion: 2, contract: "image-files-to-pdf/request/destination", inputs: [album], destination: { kind: "file", path: destination } };
        fs.writeFileSync(request, JSON.stringify(value));
        const strict = cli(env, "machine", "convert", "--request", request);
        assert.equal(strict.status, 1, strict.stdout + strict.stderr);
        const refusal = [{ code: "unrepresentable-name", stage: "selection", path: album, name: "0x70686f746f2dff2e706e67",
            reason: "This directory entry cannot be represented as a path. Stored name bytes: 0x70686f746f2dff2e706e67." }];
        assert.deepEqual(JSON.parse(strict.stdout).rejected, refusal);
        assert.ok(!fs.existsSync(destination));
        fs.writeFileSync(request, JSON.stringify({ ...value, allowPartial: true }));
        const partial = cli(env, "machine", "convert", "--request", request);
        assert.equal(partial.status, 1, partial.stdout + partial.stderr);
        const receipt = JSON.parse(partial.stdout);
        assert.deepEqual(receipt.rejected, refusal);
        assert.deepEqual(receipt.documents[0].sources, [source]);
        assert.equal(receipt.documents[0].output, destination);
        execFileSync("qpdf", ["--check", destination]);
    } finally { fs.unlinkSync(undecodable); }
});
