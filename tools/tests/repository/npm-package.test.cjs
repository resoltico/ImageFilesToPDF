"use strict";
const assert = require("node:assert/strict");
const test = require("node:test");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const { createHash } = require("node:crypto");
const Ajv = require("ajv/dist/2020");

const development = require("../../../package.json");

for (const bundled of [false, true]) {
    test(`Windows selects npm from a ${bundled ? "bundled shim" : "private prefix shim"}`, () => {
        using fixture = fs.mkdtempDisposableSync(path.join(os.tmpdir(), "iftp-npm-selection-"));
        const globalPrefix = path.join(fixture.path, "global");
        const localBin = path.join(fixture.path, "node_modules/npm/bin");
        const globalBin = path.join(globalPrefix, "node_modules/npm/bin");
        fs.mkdirSync(localBin, { recursive: true });
        fs.mkdirSync(globalBin, { recursive: true });
        fs.writeFileSync(path.join(localBin, "npm-cli.js"), 'console.log("local")');
        fs.writeFileSync(path.join(globalBin, "npm-cli.js"), 'console.log("global")');
        fs.writeFileSync(path.join(localBin, "npm-prefix.js"), `console.log(${JSON.stringify(globalPrefix)})`);
        fs.writeFileSync(path.join(fixture.path, "npm.cmd"), bundled ? "node npm-prefix.js\r\n" : "node npm-cli.js\r\n");
        const selected = path.resolve(__dirname, "../../selected-npm.mjs");
        const wrapperVariable = "npm_execpath";
        const result = spawnSync(process.execPath, ["--input-type=module", "-e",
            'Object.defineProperty(process, "platform", { value: "win32" }); const { runSelectedNpm } = await import(process.argv[1]); process.stdout.write(runSelectedNpm(["--version"]));',
            require("node:url").pathToFileURL(selected).href], {
            env: { ...process.env, PATH: fixture.path, [wrapperVariable]: "" }, encoding: "utf8"
        });
        assert.equal(result.status, 0, result.stderr);
        assert.equal(result.stdout.trim(), bundled ? "global" : "local");
    });
}

test("the npm package holds the launcher, matching guides, licence and derived manifest", async () => {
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

function verifyGuides(bytes, validateRequest) {
    const guide = bytes("README.md").toString("utf8");
    assert.match(guide, /image-files-to-pdf convert --output photos.pdf/u);
    const links = [...guide.matchAll(/\]\((?<url>[^)]+)\)/gu)].map(({ groups }) => groups.url);
    assert.deepEqual(links, ["docs/HEADLESS.md", "docs/SECURITY.md"]);
    const contract = bytes(links[0]).toString("utf8");
    assert.match(contract, /request schema v3/u);
    assert.doesNotMatch(contract, /--mode separate --output-dir/u);
    assert.match(contract, /image-files-to-pdf\/result\/page-evidence/u);
    assert.match(contract, /\]\(README\.md#verify-a-download\)/u);
    assert.match(contract, /\]\(examples\/separate\.request\.json\)/u);
    for (const link of links) { assert.ok(bytes(link).length > 0); }
    const repositoryGuide = bytes("docs/README.md").toString("utf8");
    assert.equal(repositoryGuide.match(/\[CONTRIBUTING\.md\]\((?<url>[^)]+)\)/u)?.groups.url,
        `${development.homepage}/blob/v${development.version}/CONTRIBUTING.md`);
    const example = JSON.parse(bytes("docs/examples/separate.request.json"));
    assert.deepEqual([example.schemaVersion, example.destination.kind], [3, "directory"]);
    assert.equal(example.settings?.mode, undefined);
    for (const [name, margin] of [["combined", "5"], ["separate", undefined], ["beside-sources", undefined]]) {
        const request = JSON.parse(bytes(`docs/examples/${name}.request.json`));
        assert.equal(validateRequest(request), true, JSON.stringify(validateRequest.errors));
        assert.equal(request.settings?.marginPercent, margin);
    }
}

test("one prepared candidate verifies exactly the bytes packaged and rejects replacements", async () => {
    const { prepareCandidate } = await import("../../prepare-candidate.mjs");
    const { verifyCandidate } = await import("../../release-candidate.mjs");
    const { execFileSync } = require("node:child_process");
    using destination = fs.mkdtempDisposableSync(path.join(os.tmpdir(), "iftp-candidate-"));
    const candidate = path.join(destination.path, "release");
    const digest = await prepareCandidate(candidate);
    await verifyCandidate(candidate, digest);
    const tarball = `${development.name}-${development.version}.tgz`;
    const bytes = (file) => execFileSync("tar", ["-xOf", tarball, `package/${file}`], { cwd: candidate });
    assert.deepEqual(bytes("Image-Files-to-PDF.cjs"), fs.readFileSync(path.join(candidate, "Image-Files-to-PDF.cjs")));
    assert.deepEqual(bytes("LICENSE"), fs.readFileSync(path.join(candidate, "LICENSE")));
    const schema = JSON.parse(execFileSync(process.execPath, [path.join(candidate, "Image-Files-to-PDF.cjs"), "machine", "schema", "request"]));
    verifyGuides(bytes, new Ajv().compile(schema));
    assert.equal(JSON.parse(bytes("package.json")).version, development.version);
    await assert.rejects(() => verifyCandidate(candidate, "0".repeat(64)), /do not match the prepared candidate/u);
    fs.appendFileSync(path.join(candidate, tarball), "replacement");
    await assert.rejects(() => verifyCandidate(candidate, digest), /do not match the prepared candidate/u);
});

test("an inherited older npm wrapper is refused before a tarball is written", () => {
    using directory = fs.mkdtempDisposableSync(path.join(os.tmpdir(), "iftp-npm-wrapper-"));
    const older = path.join(directory.path, "npm-older.cjs");
    fs.writeFileSync(older, 'if (process.argv[2] === "--version") { console.log("11.9.0"); } else { throw new Error("pack ran"); }');
    const wrapperVariable = "npm_execpath";
    const result = spawnSync(process.execPath, [path.join(__dirname, "../../npm-package.mjs"), directory.path],
        { env: { ...process.env, [wrapperVariable]: older }, encoding: "utf8" });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /Packaging requires npm .*selected executable reported npm 11\.9\.0.*npm_execpath and PATH/u);
    assert.deepEqual(fs.readdirSync(directory.path), ["npm-older.cjs"]);
});

test("an unsupported pack reply reports how to select the pinned executable", () => {
    using directory = fs.mkdtempDisposableSync(path.join(os.tmpdir(), "iftp-npm-reply-"));
    const wrapper = path.join(directory.path, "npm-malformed.cjs");
    const version = development.packageManager.replace(/^npm@/u, "");
    const wrapperVariable = "npm_execpath";
    for (const reply of ["[]", "not a JSON pack report"]) {
        fs.writeFileSync(wrapper, `console.log(process.argv[2] === "--version" ? ${JSON.stringify(version)} : ${JSON.stringify(reply)});`);
        const result = spawnSync(process.execPath, [path.join(__dirname, "../../npm-package.mjs"), directory.path],
            { env: { ...process.env, [wrapperVariable]: wrapper }, encoding: "utf8" });
        assert.equal(result.status, 1);
        assert.match(result.stderr, /Unrecognized npm pack report.*pinned npm executable.*npm_execpath/u);
    }
});

test("a same-version CLI replacement with a matching checksum is refused before packaging", () => {
    using directory = fs.mkdtempDisposableSync(path.join(os.tmpdir(), "iftp-npm-stale-"));
    const root = path.resolve(__dirname, "../../..");
    const tree = path.join(directory.path, "checkout");
    fs.mkdirSync(tree);
    for (const entry of ["dist", "examples", "src", "tools", "package.json", "LICENSE",
        "HEADLESS.md", "INSTALL.txt", "QA.md", "README.md", "SECURITY.md"]) {
        fs.cpSync(path.join(root, entry), path.join(tree, entry), { recursive: true });
    }
    fs.symlinkSync(path.join(root, "node_modules"), path.join(tree, "node_modules"), "junction");
    const name = "Image-Files-to-PDF.cjs";
    const executable = path.join(tree, "dist", name);
    fs.appendFileSync(executable, "\n// Same-version replacement.\n");
    const observed = spawnSync(process.execPath, [executable, "--version"], { encoding: "utf8" });
    assert.equal(observed.status, 0, observed.stderr);
    assert.equal(observed.stdout.trim(), `Image Files to PDF ${development.version}`);
    const checksum = createHash("sha256").update(fs.readFileSync(executable)).digest("hex");
    const manifest = path.join(tree, "dist", "SHA256SUMS");
    const lines = fs.readFileSync(manifest, "utf8").split("\n");
    fs.writeFileSync(manifest, lines.map((line) => line.endsWith(`  ${name}`) ? `${checksum}  ${name}` : line).join("\n"));

    const packed = spawnSync(process.execPath, [path.join(tree, "tools/npm-package.mjs"), directory.path], { encoding: "utf8" });
    assert.equal(packed.status, 1, packed.stderr);
    assert.match(packed.stderr, /dist\/Image-Files-to-PDF\.cjs is stale/u);
    assert.deepEqual(fs.readdirSync(directory.path), ["checkout"]);
});

test("a pack that writes a tarball and then returns an invalid report leaves the destination intact", () => {
    using directory = fs.mkdtempDisposableSync(path.join(os.tmpdir(), "iftp-npm-partial-"));
    const wrapper = path.join(directory.path, "npm-incomplete.cjs");
    const version = development.packageManager.replace(/^npm@/u, "");
    const tarballName = `${development.name}-${development.version}.tgz`;
    const tarball = path.join(directory.path, tarballName);
    const output = "already verified archive";
    fs.writeFileSync(tarball, output);
    fs.writeFileSync(wrapper, `
        const fs = require("node:fs");
        const path = require("node:path");
        if (process.argv[2] === "--version") {
            console.log(${JSON.stringify(version)});
        } else {
            const prefix = "--pack-destination=";
            const destination = process.argv.find((arg) => arg.startsWith(prefix)).slice(prefix.length);
            fs.writeFileSync(path.join(destination, ${JSON.stringify(tarballName)}), "unverified archive");
            console.log("invalid report");
        }
    `);
    const wrapperVariable = "npm_execpath";
    const env = { ...process.env, [wrapperVariable]: wrapper };
    const packed = spawnSync(process.execPath, [path.join(__dirname, "../../npm-package.mjs"), directory.path],
        { env, encoding: "utf8" });
    assert.equal(packed.status, 1);
    assert.match(packed.stderr, /Unrecognized npm pack report/u);
    assert.equal(fs.readFileSync(tarball, "utf8"), output);
    assert.deepEqual(fs.readdirSync(directory.path).sort(), [tarballName, path.basename(wrapper)].sort());

    const candidate = path.join(directory.path, "release");
    const prepared = spawnSync(process.execPath, [path.join(__dirname, "../../prepare-candidate.mjs"), candidate],
        { env, encoding: "utf8" });
    assert.equal(prepared.status, 1);
    assert.match(prepared.stderr, /Unrecognized npm pack report/u);
    assert.equal(fs.existsSync(candidate), false);
});

test("the packaging entry point works through a symlinked checkout path", () => {
    using directory = fs.mkdtempDisposableSync(path.join(os.tmpdir(), "iftp-npm-symlink-"));
    const alias = path.join(directory.path, "checkout");
    fs.symlinkSync(path.resolve(__dirname, "../../.."), alias, "junction");
    const result = spawnSync(process.execPath, [path.join(alias, "tools/npm-package.mjs"), directory.path], { encoding: "utf8" });
    assert.equal(result.status, 0, result.stderr);
    const archive = result.stdout.trim();
    assert.equal(path.basename(archive), `${development.name}-${development.version}.tgz`);
    assert.ok(fs.statSync(archive).isFile());
});
