"use strict";
/*
 * The npm route on POSIX: install the packed tarball globally into a private
 * prefix, run the command npm puts on PATH, and uninstall it.
 *
 * Usage: node tests/integration/npm-route.cjs <image-files-to-pdf-x.y.z.tgz>
 * The tarball comes from tools/npm-package.mjs; packing stays outside so the
 * same tarball can be installed by whichever npm the host's Node ships.
 */
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { execFileSync, spawnSync } = require("node:child_process");
const Ajv = require("ajv/dist/2020");
const { installedSchemas } = require("./lib/exact-machine.cjs");
const { interruptBeforePublication } = require("./lib/interrupted-pdf.cjs");
const { parseReceipt } = require("./lib/receipt.cjs");

const quiet = { ...process.env, "npm_config_audit": "false", "npm_config_fund": "false", "npm_config_update_notifier": "false" };
const runtimeEnvironment = Object.fromEntries(Object.entries(quiet).filter(([key]) => !key.startsWith("IMAGE_FILES_TO_PDF_")));

function packageVersion(tarball) {
    assert.ok(fs.statSync(tarball).isFile(), "pass the packed npm tarball");
    const version = /image-files-to-pdf-(?<version>\d+\.\d+\.\d+(?:-[\w.]+)?)\.tgz$/u.exec(tarball)?.groups.version;
    assert.ok(version, "the tarball name carries the package version");
    return version;
}

function runner(command, cwd) {
    return (args, options = {}) => spawnSync(command, args, { encoding: "utf8", cwd, timeout: 60000, ...options });
}

function verifyCommand(run, version) {
    const versionRun = run(["--version"]);
    assert.equal(versionRun.status, 0, versionRun.stderr);
    assert.equal(versionRun.stdout, `Image Files to PDF ${version}\n`);
    const help = run(["-h"]);
    assert.equal(help.status, 0, help.stderr);
    assert.match(help.stdout, /^ {2}image-files-to-pdf <convert\|plan> <destination> \[options\]/mu);
    assert.doesNotMatch(help.stdout, /Image-Files-to-PDF\.cjs/u);
}

function verifyHumanPlan(run, folder, photo) {
    const settings = path.join(folder, "plan-settings.json");
    fs.writeFileSync(settings, '{"schemaVersion":1,"settings":{"quality":45,"resolutionLimit":240,"background":"aBcDeF"}}');
    const human = run(["plan", "--output", path.join(folder, "human.pdf"), "--settings", settings,
        "--paper-size", "Letter", "--orientation", "Landscape", "--quality", "17", "--", photo]);
    assert.equal(human.status, 0, human.stderr);
    assert.equal(human.stderr, "");
    for (const line of ["PDF files — combined", "Image metadata — strip", "Paper size — Letter", "Orientation — Landscape",
        "Maximum resolution — 240 ppi", "JPEG quality — 17 (JPEG re-encoding only)", "Page background — #ABCDEF"]) {
        assert.ok(human.stdout.includes(line), human.stdout);
    }
    assert.match(human.stdout, /human\.pdf/u);
    assert.ok(!fs.existsSync(path.join(folder, "human.pdf")));
}

function verifyPdf(output, pages) {
    execFileSync("pdfcpu", ["validate", "--conf", "disable", "--mode=strict", output], { stdio: "pipe" });
    execFileSync("qpdf", ["--check", output], { stdio: "pipe" });
    assert.equal(Number(execFileSync("qpdf", ["--show-npages", output], { encoding: "utf8" })), pages);
}

function toolsOnPath(folder) {
    const tools = path.join(folder, "image-tools");
    fs.mkdirSync(tools);
    fs.symlinkSync(process.execPath, path.join(tools, "node"));
    for (const name of ["vips", "vipsheader"]) {
        const tool = process.env.PATH.split(path.delimiter).filter(path.isAbsolute)
            .map((directory) => path.join(directory, name))
            .find((file) => fs.statSync(file, { throwIfNoEntry: false })?.isFile());
        assert.ok(tool, `Find ${name} on the QA host PATH`);
        fs.symlinkSync(tool, path.join(tools, name));
    }
    assert.deepEqual(fs.readdirSync(tools).sort(), ["node", "vips", "vipsheader"]);
    return tools;
}

function verifyExample({ name, sources, targets, settings }, machine, validateRequest, examples) {
    const file = path.join(examples, `${name}.request.json`);
    const request = JSON.parse(fs.readFileSync(file, "utf8"));
    assert.ok(validateRequest(request), JSON.stringify(validateRequest.errors));
    const { plan } = machine("plan", file);
    assert.deepEqual(plan.documents.map((document) => document.sources), sources);
    assert.deepEqual(plan.documents.map(({ target }) => target.path), targets);
    assert.ok(targets.every((target) => !fs.existsSync(target)), "Planning must not save a PDF");
    const receipt = machine("convert", file);
    assert.deepEqual(receipt.documents.map((document) => document.sources), sources);
    assert.deepEqual(receipt.documents.map((document) => document.output), targets);
    for (const [key, value] of Object.entries(settings ?? {})) {
        assert.equal(plan.settings[key], value);
        assert.equal(receipt.settings[key], value);
    }
    for (const [index, output] of targets.entries()) { verifyPdf(output, sources[index].length); }
    if (name === "combined") {
        const { pages } = JSON.parse(execFileSync("qpdf", ["--json", targets[0]], { encoding: "utf8" }));
        for (const [index, page] of pages.entries()) {
            const mediaBox = index === 0 ? "595.2756 841.8898" : "841.8898 595.2756";
            const dictionary = execFileSync("qpdf", [`--show-object=${page.object.split(" ")[0]}`, targets[0]], { encoding: "utf8" });
            assert.ok(dictionary.includes(`/MediaBox [ 0 0 ${mediaBox} ]`), dictionary);
        }
    }
}

function verifyRecovery(run, folder, photo, environment) {
    const downloads = path.join(folder, "Downloads");
    fs.mkdirSync(downloads);
    const env = { ...environment };
    if (process.platform === "linux") {
        const configuration = path.join(folder, "xdg");
        fs.mkdirSync(configuration);
        fs.writeFileSync(path.join(configuration, "user-dirs.dirs"), 'XDG_DOWNLOAD_DIR="$HOME/Downloads"\n');
        env.XDG_CONFIG_HOME = configuration;
    }
    const staged = interruptBeforePublication(run, photo, path.join(folder, "interrupted.pdf"), env);
    const saved = path.join(folder, "next.pdf");
    const result = run(["convert", "--output", saved, photo], { env });
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /Recovered from an interrupted earlier run/u);
    assert.equal(fs.existsSync(staged), false);
    assert.deepEqual(fs.readdirSync(downloads), ["interrupted.pdf"]);
    verifyPdf(path.join(downloads, "interrupted.pdf"), 1);
    verifyPdf(saved, 1);
}

function verifyInstalledSettings(run, { examples, converted, photo, launchEnvironment }) {
    const settingsFile = path.join(examples, "custom-paper.settings.json");
    const settingsPdf = path.join(converted, "custom.pdf");
    const applied = run(["convert", "--settings", settingsFile, "--physical-ppi", "600", "--output", settingsPdf, photo], { env: launchEnvironment });
    assert.equal(applied.status, 0, applied.stderr);
    verifyPdf(settingsPdf, 1);
    const { pages } = JSON.parse(execFileSync("qpdf", ["--json", settingsPdf], { encoding: "utf8" }));
    const operators = execFileSync("qpdf", [`--show-object=${pages[0].contents[0].split(" ")[0]}`, "--filtered-stream-data", settingsPdf], { encoding: "utf8" });
    assert.match(operators, /0 0 283\.4645669291 425\.1968503937 re f/u);
    assert.match(operators, /5\.76 0 0 7\.68 .* cm/u);
    const diagnostic = run(["doctor", "--json", "--plan", "--settings", settingsFile, "--destination", converted], { env: launchEnvironment });
    assert.equal(diagnostic.status, 0, diagnostic.stdout + diagnostic.stderr);
    assert.deepEqual(JSON.parse(diagnostic.stdout).checks.map(({ id }) => id), ["node", "settings", "destination", "probe-scratch", "vipsheader"]);
}

function verifyExamples(run, folder, examples) {
    const tools = toolsOnPath(folder);
    const launchEnvironment = { ...runtimeEnvironment, HOME: folder, XDG_STATE_HOME: path.join(folder, "state"), PATH: tools };
    const schemas = installedSchemas((name) => {
        const schema = run(["machine", "schema", name]);
        assert.equal(schema.status, 0, schema.stderr);
        return schema.stdout;
    });
    const source = path.join(folder, "materials/source");
    const converted = path.join(folder, "materials/converted");
    fs.mkdirSync(path.join(source, "nested"), { recursive: true });
    fs.mkdirSync(converted, { recursive: true });
    const photos = ["front.jpg", "rear.jpg", "nested/detail.jpg"].map((file) => path.join(source, file));
    for (const [index, photo] of photos.entries()) {
        const portrait = index === 0;
        execFileSync("vips", ["black", photo, portrait ? "48" : "64", portrait ? "64" : "48", "--bands", "3"]);
    }

    const machine = (operation, file, environment = {}) => {
        const attempt = run(["machine", operation, "--request", file], {
            env: { ...launchEnvironment, ...environment }
        });
        assert.equal(attempt.status, 0, attempt.stderr + attempt.stdout);
        assert.equal(attempt.stderr, "");
        const receipt = JSON.parse(attempt.stdout);
        assert.ok(schemas.result(receipt), JSON.stringify(schemas.result.errors));
        assert.equal(receipt.state, "complete");
        assert.deepEqual(receipt.rejected, []);
        return receipt;
    };

    for (const example of [
        { name: "beside-sources", sources: [photos.slice(0, 2)], targets: [path.join(source, "Images 2026-11-30 at 12.00.00.pdf")] },
        { name: "combined", sources: [photos.slice(0, 2)], targets: [path.join(converted, "annex-photos.pdf")], settings: { imageMetadata: "strip", marginPercent: "5" } },
        { name: "separate", sources: [photos[0], photos[2], photos[1]].map((photo) => [photo]), targets: ["front.pdf", "detail.pdf", "rear.pdf"].map((name) => path.join(converted, name)), settings: { imageMetadata: "preserve" } }
    ]) {
        verifyExample(example, machine, schemas.request, examples);
    }
    verifyRecovery(run, folder, photos[0], launchEnvironment);

    const sentinel = path.join(tools, "pdfcpu");
    fs.writeFileSync(sentinel, '#!/bin/sh\n: > "$0.invoked"\nexit 99\n', { mode: 0o700 });
    const repeated = machine("convert", path.join(examples, "beside-sources.request.json"),
        { IMAGE_FILES_TO_PDF_PDFCPU: sentinel });
    assert.equal(fs.existsSync(`${sentinel}.invoked`), false);
    verifyPdf(repeated.documents[0].output, 2);
    verifyHumanPlan(run, folder, photos[0]);
    verifyInstalledSettings(run, { examples, converted, photo: photos[0], launchEnvironment });
    return JSON.stringify({ schemaVersion: 3, contract: "image-files-to-pdf/request/page-layout", inputs: [photos[0]],
        destination: { kind: "directory", path: converted } });
}

// PATH holds only a link to node, which the command's shebang needs, so every
// conversion tool is missing even where node shares a directory with them.
function verifyMissingTools(run, folder, request) {
    const nodeOnly = path.join(folder, "node-only");
    fs.mkdirSync(nodeOnly);
    fs.symlinkSync(process.execPath, path.join(nodeOnly, "node"));
    const bare = run(["machine", "convert", "--request", "-"], { input: request, env: { ...runtimeEnvironment, PATH: nodeOnly } });
    assert.equal(bare.status, 3, bare.stderr);
    const refused = parseReceipt(bare.stdout);
    assert.deepEqual(refused.issues.map(({ code }) => code), ["tool-missing", "tool-missing", "install-hint"]);
}

function verifyRejectedNode(run, folder) {
    const diagnosticSchema = JSON.parse(run(["machine", "schema", "doctor"]).stdout);
    const validate = new Ajv().compile(diagnosticSchema);
    const olderNodes = (process.env.IFTP_REJECTED_NODE ?? "").split(path.delimiter).filter(Boolean);
    for (const node of olderNodes) {
        const nodeOnly = fs.mkdtempSync(path.join(folder, "older-node-"));
        fs.symlinkSync(node, path.join(nodeOnly, "node"));
        const refused = run(["machine", "plan", "--request", "-"], {
            input: "not a request", env: { ...runtimeEnvironment, PATH: nodeOnly }
        });
        assert.equal(refused.status, 3, refused.stderr);
        assert.deepEqual(parseReceipt(refused.stdout).issues.map(({ code }) => code), ["runtime-unsupported"]);
        const diagnostic = run(["doctor", "--json", "--plan"], { env: { ...runtimeEnvironment, PATH: nodeOnly } });
        assert.equal(diagnostic.status, 1, diagnostic.stderr);
        assert.equal(diagnostic.stderr, "");
        const report = JSON.parse(diagnostic.stdout);
        assert.ok(validate(report), JSON.stringify(validate.errors));
        assert.equal(report.scope, "inspection");
        assert.equal(report.healthy, false);
        const [nodeCheck] = report.checks;
        assert.deepEqual([nodeCheck.id, nodeCheck.status, nodeCheck.version],
            ["node", "failed", execFileSync(node, ["-p", "process.versions.node"], { encoding: "utf8" }).trim()]);
    }
    return olderNodes.length;
}

function main(tarball) {
    const version = packageVersion(tarball);
    using work = fs.mkdtempDisposableSync(path.join(fs.realpathSync(os.tmpdir()), "iftp-npm-route-"));
    const prefix = path.join(work.path, "prefix");
    const command = path.join(prefix, "bin", "image-files-to-pdf");
    execFileSync("npm", ["install", "--global", "--prefix", prefix, tarball], { env: quiet, stdio: "pipe" });
    const installed = fs.realpathSync(command);
    assert.equal(path.basename(installed), "Image-Files-to-PDF.cjs", "npm links the command to the CLI artifact");
    const packed = execFileSync("tar", ["-xOf", tarball, "package/Image-Files-to-PDF.cjs"]);
    assert.deepEqual(fs.readFileSync(installed), packed, "the npm launcher runs the executable from the tested archive");
    assert.doesNotMatch(packed.toString("utf8"), /pdfcpu/iu);
    const run = runner(command, work.path);
    verifyCommand(run, version);
    const rejectedNodes = verifyRejectedNode(run, work.path);
    const examples = path.join(path.dirname(installed), "docs", "examples");
    verifyMissingTools(run, work.path, verifyExamples(run, work.path, examples));
    execFileSync("npm", ["uninstall", "--global", "--prefix", prefix, "image-files-to-pdf"], { env: quiet, stdio: "pipe" });
    assert.equal(fs.existsSync(command), false, "uninstall removes the command");
    const olderNodeProbes = rejectedNodes ? `, older Node refusal probes (${rejectedNodes})` : "";
    process.stdout.write(`npm route passed on ${process.platform} ${process.arch}: install, help, examples, recovery, missing tools${olderNodeProbes} and uninstall for ${version}.\n`);
}

main(path.resolve(process.argv[2] ?? ""));
