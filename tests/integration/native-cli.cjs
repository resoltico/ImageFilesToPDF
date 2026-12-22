"use strict";
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { execFile, execFileSync, spawn } = require("node:child_process");
const { promisify } = require("node:util");
const { fileURLToPath, pathToFileURL } = require("node:url");
const { runChild, assertCompleted, failure } = require("./lib/cli-diagnostics.cjs");
const { verifyExactMachine } = require("./lib/exact-machine.cjs");
const { besideRequest } = require("./lib/beside-request.cjs");
const { parseReceipt } = require("./lib/receipt.cjs");
const heifFixtures = require("./lib/heif-fixtures.cjs");
const { damagedSamples } = require("./lib/damaged-samples.cjs");
const { pngFixtures } = require("./lib/png-fixtures.cjs");
const { COMPLETION_PREFIX, nativeCliCases, nativeCliInvocation } = require("./lib/native-cli-cases.cjs");

const run = promisify(execFile);
const artifact = path.resolve(process.env.IFTP_TEST_CLI ?? "dist/Image-Files-to-PDF.cjs");
const windows = process.platform === "win32";
const settings = { mode: "combined", paperSize: "A4", orientation: "Portrait", resolutionLimit: 300, quality: 82, background: "#FFFFFF", timestamp: "20261029_012345" };
const ROUNDS = 12;

function requestArgs(settingsFile, inputs, folder) {
    const name = path.join(folder, `request-${process.hrtime.bigint()}.json`);
    fs.writeFileSync(name, besideRequest(settingsFile, inputs));
    return ["machine", "convert", "--request", name];
}

async function cli(settingsFile, inputs, cwd, { expected = 0, env = process.env, timeout = 90000, context = "conversion" } = {}) {
    const result = await runChild(process.execPath, [artifact, ...requestArgs(settingsFile, inputs, cwd)], { cwd, env, timeout });
    const diagnostics = { context, cwd };
    assertCompleted(result, diagnostics);
    if (result.status !== expected) { assert.fail(failure(result, diagnostics)); }
    assert.doesNotMatch(result.stderr, /\n\s+at\s+\S/u);
    return result.stdout;
}

function config(folder, mode = "combined") {
    const file = path.join(folder, `page settings ${mode}.json`);
    fs.writeFileSync(file, JSON.stringify({ ...settings, mode }));
    return file;
}

async function verifySetup(folder, photo) {
    const settingsFile = config(folder);
    const environment = Object.fromEntries(Object.entries(process.env).filter(([key]) =>
        key.toUpperCase() !== "PATH" && !key.startsWith("IMAGE_FILES_TO_PDF_")));
    const withoutTools = process.platform === "darwin" ? "/usr/bin:/bin" : path.join(folder, "empty-path");
    const withPath = (value) => ({ ...environment, PATH: value });
    const all = parseReceipt(await cli(settingsFile, [photo], folder, { expected: 3, env: withPath(withoutTools) }));
    assert.equal(all.state, "setup-failed");
    assert.deepEqual(all.issues.slice(0, 3).map(({ code, params }) => [code, params]), [
        ["tool-missing", { name: "vips", cause: "missing" }], ["tool-missing", { name: "vipsheader", cause: "missing" }], ["tool-missing", { name: "pdfcpu", cause: "missing" }]
    ]);
    const [hint] = all.issues.slice(3);
    assert.equal(all.issues.length, 4);
    assert.equal(hint.code, "install-hint");
    assert.deepEqual(hint.params, { platform: process.platform, packages: ["libvips", "pdfcpu"] });
    const section = { darwin: "macos", linux: "linux", win32: "windows" }[process.platform];
    assert.equal(hint.message, `Install libvips and pdfcpu. See the installation guide (https://github.com/resoltico/ImageFilesToPDF#${section}).`);
    if (process.platform === "darwin") {
        const tools = fs.mkdtempSync(path.join(folder, "only-vips-"));
        for (const name of ["vips", "vipsheader"]) {
            const source = execFileSync("/usr/bin/which", [name], { encoding: "utf8" }).trim();
            fs.symlinkSync(source, path.join(tools, name));
        }
        const missing = parseReceipt(await cli(settingsFile, [photo], folder, { expected: 3, env: withPath(`${tools}:/usr/bin:/bin`) }));
        assert.deepEqual(missing.issues.map(({ code, params }) => [code, params]), [
            ["tool-missing", { name: "pdfcpu", cause: "missing" }], ["install-hint", { platform: "darwin", packages: ["pdfcpu"] }]
        ]);
        assert.match(missing.issues[1].message, /Install pdfcpu\. See the installation guide .*#macos/u);
    }
    assert.equal(all.documents.length, 0);
    process.stdout.write(`Setup issue parameters and package guidance passed on ${process.platform}.\n`);
}

function verifyPdf(file, pages) {
    execFileSync("pdfcpu", ["validate", "--conf", "disable", "--mode=strict", file], { stdio: "pipe" });
    execFileSync("qpdf", ["--check", file], { stdio: "pipe" });
    assert.equal(Number(execFileSync("qpdf", ["--show-npages", file], { encoding: "utf8" }).trim()), pages);
}

async function raceReplies(settingsFile, inputs, cwd, details) {
    const contenders = [1, 2].map((contender) => cli(pathToFileURL(settingsFile).href, inputs, cwd,
        { context: { phase: "beside-source publication race", ...details, contender } }));
    const completed = await Promise.allSettled(contenders);
    const errors = completed.filter(({ status }) => status === "rejected").map(({ reason }) => reason.message);
    assert.deepEqual(errors, [], errors.join("\n"));
    return completed.flatMap(({ value }) => parseReceipt(value).documents);
}

function verifyRaceOutputs(docs, { dir, mode, first, second, base, photo }) {
    assert.equal(docs.length, mode === "combined" ? 2 : 4);
    assert.equal(new Set(docs.map((document) => document.output)).size, docs.length);
    assert.ok(fs.statSync(path.join(dir, base)).isDirectory());
    for (const document of docs) {
        assert.equal(document.state, "saved");
        assert.ok(document.sources.every((file) => [first, second].includes(file)));
        assert.ok(fs.readdirSync(dir).includes(path.basename(document.output)));
        verifyPdf(document.output, mode === "combined" ? 2 : 1);
    }
    assert.deepEqual(fs.readFileSync(first), fs.readFileSync(photo));
    assert.deepEqual(fs.readFileSync(second), fs.readFileSync(photo));
    assert.ok(!fs.readdirSync(dir).some((name) => name.startsWith(".ImageFilesToPDF-")));
}

async function verifyModes(folder, photo) {
    for (const mode of ["combined", "separate"]) {
        const settingsFile = config(folder, mode);
        for (let round = 1; round <= ROUNDS; round += 1) {
            const dir = fs.mkdtempSync(path.join(folder, `${mode}-`));
            const first = path.join(dir, "A é photo.png");
            const second = path.join(dir, "-B's photo.png");
            fs.copyFileSync(photo, first);
            fs.copyFileSync(photo, second);
            const base = mode === "combined" ? "Images 2026-10-29 at 01.23.45.pdf" : "A é photo.pdf";
            fs.mkdirSync(path.join(dir, base));
            // Both artifacts race the same occupied name and the same first suffix.
            const docs = await raceReplies(settingsFile, [path.basename(first), path.basename(second)], dir, { mode, round });
            verifyRaceOutputs(docs, { dir, mode, first, second, base, photo });
        }
    }
}

async function verifyFormats(folder, photo, hevcUnavailable) {
    const inputs = [photo];
    for (const extension of ["jpg", "tif", "webp"]) {
        const file = path.join(folder, `image.${extension}`);
        execFileSync("vips", ["copy", photo, file], { stdio: "pipe" });
        inputs.push(file);
    }
    const fixtures = hevcUnavailable ? { avif: heifFixtures.avif } : heifFixtures;
    for (const [extension, bytes] of Object.entries(fixtures)) {
        const file = path.join(folder, `image.${extension}`);
        fs.writeFileSync(file, bytes);
        inputs.push(file);
    }
    const expectedBytes = inputs.map((file) => fs.readFileSync(file));
    const reply = parseReceipt(await cli(config(folder), inputs, folder));
    assert.equal(reply.state, "complete");
    verifyPdf(reply.documents[0].output, inputs.length);
    inputs.forEach((file, index) => assert.deepEqual(fs.readFileSync(file), expectedBytes[index]));
}

async function verifyDamage(folder) {
    const samples = damagedSamples(folder);
    const result = parseReceipt(await cli(config(folder), Object.keys(samples), folder, { expected: 1 }));
    assert.deepEqual(result.documents, []);
    assert.deepEqual(Object.fromEntries(result.rejected.map(({ name, code }) => [name, code])), {
        "cut.jpg": "damaged", "cut.png": "damaged", "cut.tif": "damaged",
        "cut.webp": "damaged", "text.png": "unsupported-content"
    });
    for (const [file, contents] of Object.entries(samples)) { assert.deepEqual(fs.readFileSync(file), contents); }
    assert.equal(result.rejected.length, Object.keys(samples).length);
    process.stdout.write(`Measured damage and unknown-format outcomes passed on ${process.platform}.\n`);
}

async function verifyHevcRefusal(folder) {
    const file = path.join(folder, "unsupported codec.heic");
    const following = path.join(folder, "z-after-hevc.png");
    fs.writeFileSync(file, heifFixtures.heic);
    fs.writeFileSync(following, pngFixtures().still);
    const result = parseReceipt(await cli(config(folder, "separate"), [file, following], folder, { expected: 1 }));
    const [record, saved] = result.documents;
    assert.equal(record.state, "failed");
    assert.ok(record.issues.some(({ code, message }) => code === "decoder-missing" && /\bHEVC\b/u.test(message) && /ImageFilesToPDF#windows/u.test(message)),
        JSON.stringify(record.issues));
    assert.equal(saved.state, "saved");
    assert.equal(saved.output, path.join(folder, "z-after-hevc.pdf"));
    assert.ok(!fs.existsSync(path.join(folder, "unsupported codec.pdf")));
    assert.deepEqual(fs.readFileSync(file), heifFixtures.heic);
    process.stdout.write(`Pinned libvips HEVC capability check: ${JSON.stringify(record.issues)}\n`);
}

async function verifyPngCounts(folder) {
    const settingsFile = config(folder);
    const fixtures = pngFixtures();
    const files = Object.fromEntries(Object.keys(fixtures).map((key) => [key, path.join(folder, `${key}.png`)]));
    for (const [key, bytes] of Object.entries(fixtures)) { fs.writeFileSync(files[key], bytes); }
    const result = parseReceipt(await cli(settingsFile, Object.values(files), folder, { expected: 1 }));
    assert.equal(result.documents.length, 1);
    assert.deepEqual(result.documents[0].sources, [files.still]);
    const codes = Object.fromEntries(result.rejected.map((item) => [path.basename(item.path, ".png"), item.code]));
    assert.deepEqual(codes, { malformed: "damaged", oneFrame: "multiple-images", twoFrames: "multiple-images", separateDefault: "multiple-images" });
    verifyPdf(result.documents[0].output, 1);
    for (const [key, bytes] of Object.entries(fixtures)) { assert.deepEqual(fs.readFileSync(files[key]), bytes); }
}

async function verifyNamespace(folder, photo) {
    const scope = path.join(folder, "namespace");
    fs.mkdirSync(scope);
    const jpeg = path.join(scope, "Photo.jpg");
    const png = path.join(scope, "photo.png");
    execFileSync("vips", ["copy", photo, jpeg]);
    fs.copyFileSync(photo, png);
    const probe = path.join(scope, "name");
    fs.mkdirSync(probe);
    const matches = fs.existsSync(path.join(scope, "NAME"));
    const separate = config(folder, "separate");
    const result = parseReceipt(await cli(separate, [jpeg, png], folder));
    const expected = matches ? ["Photo.pdf", "photo 2.pdf"] : ["Photo.pdf", "photo.pdf"];
    assert.deepEqual(result.documents.map((document) => path.basename(document.output)).sort(), expected.sort());
}

async function verifyExtensionCollisions(folder, photo) {
    const separate = config(folder, "separate");
    const same = path.join(folder, "same extension");
    const mixed = path.join(folder, "mixed extensions");
    for (const [parent, names] of [[same, ["inner.png", "inner.png"]], [mixed, ["a.png", "a.jpg", "a.png"]]]) {
        for (const [index, name] of names.entries()) {
            const child = path.join(parent, String(index));
            fs.mkdirSync(child, { recursive: true });
            fs.copyFileSync(photo, path.join(child, name));
        }
    }
    const expected = [[same, ["inner.pdf", "inner 2.pdf"]], [mixed, ["a.pdf", "a 2.pdf", "a 3.pdf"]]];
    for (const [parent, names] of expected) {
        // Keep the conversions independent and check output paths in plan order.
        const reply = parseReceipt(await cli(separate, [parent], folder));
        assert.deepEqual(reply.documents.map((document) => path.basename(document.output)), names);
        for (const document of reply.documents) { verifyPdf(document.output, 1); }
    }
}

async function verifySelectionLinks(folder, photo) {
    const outside = path.join(folder, "outside");
    const selected = path.join(folder, "selected");
    fs.mkdirSync(outside);
    fs.mkdirSync(selected);
    fs.copyFileSync(photo, path.join(outside, "outside.png"));
    const source = path.join(selected, "inside.png");
    fs.copyFileSync(photo, source);
    const link = path.join(selected, "linked");
    fs.symlinkSync(outside, link, windows ? "junction" : "dir");
    const combined = config(folder);
    const result = parseReceipt(await cli(combined, [selected], folder));
    assert.deepEqual(result.documents[0].sources, [source]);
    const refusal = parseReceipt(await cli(combined, [link], folder, { expected: 1 }));
    assert.equal(refusal.rejected[0].code, "link");
    const direct = path.join(outside, "outside.png");
    const through = parseReceipt(await cli(combined, [path.join(link, "outside.png")], folder));
    assert.deepEqual(through.documents[0].sources, [direct]);
    verifyPdf(through.documents[0].output, 1);
}

async function verifyMacPackages(folder, photo) {
    const selected = path.join(folder, "native packages");
    fs.mkdirSync(selected);
    const pixel = path.join(selected, "visible.png");
    fs.copyFileSync(photo, pixel);
    for (const name of ["Proj.xcodeproj", "Song.band", "Lib.photoslibrary"]) {
        const bundle = path.join(selected, name);
        fs.mkdirSync(bundle);
        fs.copyFileSync(photo, path.join(bundle, "inner.png"));
    }
    const input = selected.replace(/^\/private(?=\/var\/)/u, "");
    const result = parseReceipt(await cli(config(folder), [input], folder));
    assert.deepEqual(result.documents[0].sources, [pixel]);
    verifyPdf(result.documents[0].output, 1);
    assert.ok(!fs.existsSync(path.join(selected, "inner.pdf")));
    process.stdout.write("macOS skipped xcodeproj, band and photoslibrary packages.\n");
}

async function verifyTransport(folder, photo) {
    const configFile = config(folder);
    const plain = await run(process.execPath, [artifact, "convert", "--beside-sources", photo], { cwd: folder, encoding: "utf8" });
    const saved = path.join(folder, "fixture.pdf");
    assert.ok(plain.stdout.includes(saved));
    assert.equal(plain.stderr, "");
    verifyPdf(saved, 1);
    const broken = await run(process.execPath, [artifact, "machine", "convert", "--unknown", photo], { cwd: folder, encoding: "utf8" }).catch((error) => error);
    assert.equal(broken.code, 2);
    assert.equal(parseReceipt(broken.stdout).issues[0].code, "usage");
    const setup = parseReceipt(await cli(configFile, [photo], folder,
        { expected: 3, env: { ...process.env, IMAGE_FILES_TO_PDF_VIPS: path.join(folder, "missing.exe") } }));
    assert.equal(setup.state, "setup-failed");

    const output = path.join(folder, "broken stream.pdf");
    const source = path.join(folder, "broken stream.png");
    fs.copyFileSync(photo, source);
    const child = spawn(process.execPath, [artifact, ...requestArgs(configFile, [source], folder)], { cwd: folder });
    child.stdout.destroy();
    child.stderr.setEncoding("utf8");
    let errors = "";
    child.stderr.on("data", (text) => { errors += text; });
    const status = await new Promise((resolve, reject) => { child.on("error", reject); child.on("close", resolve); });
    assert.equal(status, 1, errors);
    assert.match(errors, /Standard output could not be completed\./u);
    verifyPdf(output, 1);
}

async function exactSecondVolume(folder, photo, target) {
    const output = path.join(target, "external exact.pdf");
    const request = path.join(folder, "exact-volume.json");
    fs.writeFileSync(request, JSON.stringify({ schemaVersion: 2, contract: "image-files-to-pdf/request/destination", inputs: [photo], destination: { kind: "file", path: output } }));
    const args = [artifact, "machine", "convert", "--request", request];
    const written = await runChild(process.execPath, args, { cwd: folder, timeout: 90000 });
    const details = { context: "exact cross-volume publication", cwd: folder, files: target };
    assertCompleted(written, details);
    if (written.status !== 0) { assert.fail(failure(written, details)); }
    const saved = parseReceipt(written.stdout);
    assert.equal(saved.documents[0].output, output);
    verifyPdf(output, 1);
    const original = fs.readFileSync(output);
    const result = await run(process.execPath, args, { encoding: "utf8" }).catch((error) => error);
    assert.equal(result.code, 1);
    assert.equal(parseReceipt(result.stdout).issues[0].code, "output-exists");
    assert.deepEqual(fs.readFileSync(output), original);
    assert.deepEqual(fs.readdirSync(target).filter((name) => name.startsWith("external exact")), ["external exact.pdf"]);
}
async function verifySecondVolume(folder, photo, secondVolume, cardVolume) {
    const first = fs.statSync(folder).dev;
    const second = fs.statSync(secondVolume).dev;
    assert.notEqual(first, second, "the cross-volume probe must use a separate device");
    using target = fs.mkdtempDisposableSync(path.join(secondVolume, "iftp-cross-"));
    for (const mode of ["combined", "separate"]) {
        const inputName = `cross-volume-${mode}.png`;
        const source = path.join(target.path, inputName);
        fs.copyFileSync(photo, source);
        const base = inputName.replace(/\.png$/u, ".pdf");
        const intended = path.join(target.path, base);
        if (cardVolume) { fs.writeFileSync(intended, "occupied", { flag: "wx" }); }
        // Sequentially exercise both modes against the same physical volume.
        const result = parseReceipt(await cli(config(folder, mode), [source], folder));
        assert.equal(result.documents[0].state, "saved");
        verifyPdf(result.documents[0].output, 1);
        assert.deepEqual(fs.readFileSync(source), fs.readFileSync(photo));
        if (cardVolume) {
            assert.equal(fs.readFileSync(intended, "utf8"), "occupied");
            assert.equal(result.documents[0].output, path.join(target.path, base.replace(/\.pdf$/u, " 2.pdf")));
        } else { assert.equal(result.documents[0].output, intended); }
    }
    await exactSecondVolume(folder, photo, target.path);
    assert.ok(!fs.readdirSync(target.path).some((name) => name.startsWith(".ImageFilesToPDF-")));
    process.stdout.write(`Exclusive cross-volume publication passed in both modes (${cardVolume ?? "normal volume"}).\n`);
}

async function verifyWindowsLongArguments(folder, photo) {
    const input = path.join(folder, "long-argv");
    fs.mkdirSync(input);
    const windowsLimit = 32767;
    const filename = (index) => path.join(input, `${String(index).padStart(3, "0")}${"n".repeat(138)} photo.png`);
    const count = Math.floor(windowsLimit / (filename(0).length + 1)) + 1;
    const filenames = Array.from({ length: count }, (unused, index) => filename(index));
    assert.ok(filenames.reduce((units, file) => units + file.length + 1, 0) > windowsLimit);
    for (const file of filenames) { fs.copyFileSync(photo, file); }
    const result = parseReceipt(await cli(config(folder), [input], folder, { timeout: 900000 }));
    const [document] = result.documents;
    assert.deepEqual(document.sources, filenames);
    verifyPdf(document.output, filenames.length);
    for (const file of filenames) { assert.deepEqual(fs.readFileSync(file), fs.readFileSync(photo)); }
    process.stdout.write("Windows converted a source list exceeding one native command line.\n");
}

async function verifySelection(folder, photo) {
    await verifyNamespace(folder, photo);
    await verifyExtensionCollisions(folder, photo);
    await verifySelectionLinks(folder, photo);
    if (process.platform === "darwin") { await verifyMacPackages(folder, photo); }
}

async function checkedRun(folder, options) {
    const { caseSet, secondVolume, cardVolume, hevcUnavailable } = options;
    const cases = nativeCliCases(options);
    const photo = path.join(folder, "fixture.png");
    execFileSync("vips", ["black", photo, "64", "48", "--bands", "3"], { stdio: "pipe" });
    const crossVolume = () => verifySecondVolume(folder, photo, secondVolume, cardVolume);
    const checks = {
        "exact-destination": () => verifyExactMachine(artifact, folder, photo),
        setup: () => verifySetup(folder, photo),
        damage: () => verifyDamage(folder),
        formats: () => verifyFormats(folder, photo, hevcUnavailable),
        "hevc-refusal": () => verifyHevcRefusal(folder),
        "png-counts": () => verifyPngCounts(folder, photo),
        selection: () => verifySelection(folder, photo),
        "publication-races": () => verifyModes(folder, photo),
        transport: () => verifyTransport(folder, photo),
        "windows-arguments": () => verifyWindowsLongArguments(folder, photo),
        "cross-volume": crossVolume, FAT32: crossVolume, exFAT: crossVolume
    };
    for (const name of cases) { await checks[name](); }
    assert.equal(fileURLToPath(pathToFileURL(photo)), photo);
    if (caseSet === "full") {
        if (!secondVolume) { process.stdout.write("Second-volume check requires --second-volume.\n"); }
        process.stdout.write(`Native CLI on ${process.platform}/${process.arch} Node ${process.version}: still formats, ${ROUNDS} races per mode, Unicode, strict PDF checks, malformed request, unusable override and broken receipt.\n`);
    }
    return { caseSet, cases };
}

async function main() {
    const options = nativeCliInvocation(process.argv.slice(2));
    const directory = fs.realpathSync.native(os.tmpdir());
    const folder = fs.mkdtempSync(path.join(directory, "iftp-native-"));
    const completed = await checkedRun(folder, options).catch((error) => {
        process.stderr.write(`Native CLI fixtures retained at ${folder}\n`);
        throw error;
    });
    fs.rmSync(folder, { recursive: true, force: true });
    process.stdout.write(`${COMPLETION_PREFIX}${JSON.stringify(completed)}\n`);
}
main().catch((error) => { process.stderr.write(`${error.stack}\n`); process.exitCode = 1; });
