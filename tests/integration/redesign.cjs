"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { execFileSync, spawn, spawnSync } = require("node:child_process");
const { pathToFileURL } = require("node:url");
const { Buffer } = require("node:buffer");
const { setTimeout } = require("node:timers");
const { once } = require("node:events");
const Ajv = require("ajv/dist/2020");
const { VERSION } = require("../../src/core/product.js");
const { runChild, assertCompleted, failure } = require("./lib/cli-diagnostics.cjs");
const { hiddenSelection, exactFilename } = require("./lib/selection-evidence.cjs");
const { pngFixtures } = require("./lib/png-fixtures.cjs");
const { verifyRaceRecovery } = require("./lib/exact-machine.cjs");
const artifact = path.resolve(process.argv[2] ?? process.env.IFTP_TEST_CLI ?? "dist/Image-Files-to-PDF.cjs");
const temporary = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), "iftp-redesign-"));
const workspace = path.join(temporary, "case");
fs.mkdirSync(workspace);
const home = path.join(temporary, "home");
const configHome = path.join(home, ".config");
for (const folder of [path.join(home, "Downloads"), configHome]) { fs.mkdirSync(folder, { recursive: true }); }
fs.writeFileSync(path.join(configHome, "user-dirs.dirs"), 'XDG_DOWNLOAD_DIR="$HOME/Downloads"\n');
const environment = { ...process.env, HOME: home, USERPROFILE: home, LOCALAPPDATA: path.join(home, "Local"),
    XDG_CONFIG_HOME: configHome, XDG_STATE_HOME: path.join(home, "state") };
const ajv = new Ajv({ allErrors: true });
const tool = (name, args) => execFileSync(name, args, { stdio: ["ignore", "pipe", "pipe"] });
const launch = (args, options = {}) => spawnSync(process.execPath, [artifact, ...args], {
    cwd: workspace, env: environment, encoding: "utf8", timeout: 60000, ...options
});
const call = (args, status, options) => {
    const actual = launch(args, options);
    assert.equal(actual.status, status, JSON.stringify(actual));
    return actual;
};

function childResult(child) {
    let stderr = "", stdout = "";
    child.stdout.setEncoding("utf8").on("data", (chunk) => { stdout += chunk; });
    child.stderr.setEncoding("utf8").on("data", (chunk) => { stderr += chunk; });
    return once(child, "close").then(([status, signal]) => ({ status, signal, stdout, stderr }));
}
function verifyPdf(pdf, pages) {
    tool("qpdf", ["--check", pdf]);
    assert.equal(Number(tool("qpdf", ["--show-npages", pdf])), pages);
}
function makeRequest(inputs, destination, options = {}) {
    return { schemaVersion: 2, contract: "image-files-to-pdf/request/destination", inputs, destination, ...options };
}

function jpeg(name, color) {
    const svg = path.join(workspace, "fixture.svg");
    fs.writeFileSync(svg, `<svg xmlns="http://www.w3.org/2000/svg" width="800" height="400"><path fill="${color}" d="M0 0h800v400H0z"/><path fill="#ffde40" d="M0 0h240v100H0z"/></svg>`);
    tool("vips", ["copy", svg, `${name}[Q=93,keep=none]`]);
}

function pageColor(pdf, page, point = "150 210") {
    const prefix = path.join(workspace, "page");
    tool("pdftoppm", ["-r", "36", "-f", String(page), "-l", String(page), "-singlefile", "-png", pdf, prefix]);
    const pixel = tool("vips", ["getpoint", `${prefix}.png`, ...point.split(" ")]).toString().trim();
    return pixel.split(/\s+/u).map(Number);
}

function transport() {
    assert.match(call(["--help"], 0).stdout, /--output FILE\.pdf/u);
    assert.equal(call(["--version"], 0).stdout, `Image Files to PDF ${VERSION}\n`);
    const requestSchema = JSON.parse(call(["machine", "schema", "request"], 0).stdout);
    const resultSchema = JSON.parse(call(["machine", "schema", "result"], 0).stdout);
    const acceptRequest = ajv.compile(requestSchema);
    const acceptResult = ajv.compile(resultSchema);
    function result(raw, status) {
        if (status !== undefined) { assert.equal(raw.status, status, raw.stdout + raw.stderr); }
        assert.equal(raw.stderr, "");
        assert.equal(raw.stdout.split("\n").length, 2);
        const value = JSON.parse(raw.stdout);
        assert.ok(acceptResult(value), JSON.stringify(acceptResult.errors));
        assert.equal(value.schemaVersion, 3);
        assert.equal(value.contract, "image-files-to-pdf/result/destination");
        assert.equal(value.toolVersion, VERSION);
        return value;
    }
    const machine = (verb, input, status) => result(call(["machine", verb, "--request", "-"], status, { input }));
    const json = (verb, request, status) => machine(verb, JSON.stringify(request), status);
    return { result, machine, json, acceptRequest };
}

function fixture() {
    const source = path.join(workspace, "materials", "source");
    const converted = path.join(workspace, "materials", "converted");
    fs.mkdirSync(source, { recursive: true });
    fs.mkdirSync(converted);
    const front = path.join(source, "front.jpg");
    const rear = path.join(source, "rear.jpg");
    jpeg(front, "#df2430");
    jpeg(rear, "#204fba");
    const inputs = ["materials/source/front.jpg", "materials/source/rear.jpg"];
    const exact = (name) => ({ kind: "file", path: `materials/converted/${name}.pdf` });
    const requestFile = path.join(workspace, "request.json");
    return { front, rear, source, converted, inputs, exact, requestFile };
}

function protectedRerun(json, request, { target, converted }) {
    const before = fs.statSync(target, { bigint: true }).ino;
    const bytes = fs.readFileSync(target);
    const occupied = json("convert", request, 1);
    assert.equal(occupied.issues[0].code, "output-exists");
    assert.equal(occupied.documents.length, 0);
    assert.equal(json("plan", request, 1).issues[0].code, "output-exists");
    assert.deepEqual(fs.readFileSync(target), bytes);
    assert.equal(fs.statSync(target, { bigint: true }).ino, before);
    assert.deepEqual(fs.readdirSync(converted), ["annex-photos.pdf"]);
}

function exactCase({ result, json, acceptRequest }, { front, rear, source, converted, inputs, exact, requestFile }) {
    const stored = fs.readdirSync(source);
    const originals = stored.map((name) => fs.readFileSync(path.join(source, name)));
    const request = makeRequest(inputs, exact("annex-photos"), { order: "given" });
    assert.ok(acceptRequest(request));
    fs.writeFileSync(requestFile, JSON.stringify(request));
    const plan = result(call(["machine", "plan", "--request", pathToFileURL(requestFile).href], 0));
    assert.deepEqual(plan, json("plan", request, 0));
    assert.equal(plan.plan.settings.imageMetadata, "strip");
    assert.deepEqual(plan.plan.documents[0].sources, [front, rear]);
    assert.deepEqual(fs.readdirSync(converted), []);
    assert.ok(!fs.existsSync(path.join(home, "state", "image-files-to-pdf", "workspaces")));
    assert.ok(!fs.existsSync(path.join(home, "Library", "Application Support", "Image Files to PDF", "Workspaces")));

    const flags = ["convert", "--output", request.destination.path, "--order", "given", "--", ...inputs];
    const target = path.join(converted, "annex-photos.pdf");
    const human = call(flags, 0);
    assert.match(human.stdout, /annex-photos\.pdf/u);
    assert.equal(human.stderr, "");
    verifyPdf(target, 2);
    const [red, , blue] = pageColor(target, 1);
    const [secondRed, , secondBlue] = pageColor(target, 2);
    assert.ok(red > blue + 100 && secondBlue > secondRed + 100);
    protectedRerun(json, request, { target, converted });
    assert.deepEqual(fs.readdirSync(source), stored);
    assert.deepEqual(stored.map((name) => fs.readFileSync(path.join(source, name))), originals);
    process.stdout.write("CLH exact destination, ordered rendered pages, read-only plan, and protected rerun passed.\n");
}

async function checkStdinStop(result) {
    const marker = path.join(temporary, "stdin-reading");
    const preload = path.join(temporary, "observe-stdin.cjs");
    fs.writeFileSync(preload, `
        const fs = require("node:fs");
        const input = process.stdin;
        const { on } = input;
        input.on = function observe(event, listener) {
            const subscribed = on.call(this, event, listener);
            if (event === "data") { fs.writeFileSync(${JSON.stringify(marker)}, ""); }
            return subscribed;
        };
    `);
    const held = spawn(process.execPath, ["--require", preload, artifact, "machine", "convert", "--request", "-"],
        { cwd: workspace, env: environment, timeout: 60000, killSignal: "SIGKILL" });
    const canceled = childResult(held);
    try {
        held.stdin.write('{"schemaVersion":');
        const until = Date.now() + 30000;
        while (!fs.existsSync(marker) && held.exitCode === null && held.signalCode === null && Date.now() < until) {
            await new Promise((resolve) => { setTimeout(resolve, 25); });
        }
        assert.ok(fs.existsSync(marker), "the installed CLI did not begin reading stdin");
        assert.ok(held.kill("SIGINT"));
        const stop = await canceled;
        assert.equal(stop.signal, null, JSON.stringify(stop));
        assert.equal(result(stop, 1).state, "canceled");
    } finally { held.stdin.destroy(); held.kill(); }
}

async function strictTransport({ result, machine }, { inputs, exact, requestFile }) {
    const request = makeRequest(inputs, exact("strict-transport"));
    fs.writeFileSync(requestFile, JSON.stringify(request));
    const invalid = [
        ["{}{}", "request-json"],
        ['{"schemaVersion":1,"schema\\u0056ersion":1}', "duplicate-key"],
        [Buffer.from([0xff, 0xfe]), "request-encoding"],
        ["\uFEFF{}", "request-encoding"],
        [JSON.stringify({ ...request, schemaVersion: 1 }), "request-version"],
        [JSON.stringify({ ...request, surprise: false }), "request-field"],
        [JSON.stringify({ ...request, destination: { kind: "file" }, allowPartial: true }), "destination-path"],
        [" ".repeat(1048577), "request-too-large"]
    ];
    for (const [input, issue] of invalid) { assert.equal(machine("convert", input, 2).issues[0].code, issue); }
    assert.equal(result(call(["machine", "plan"], 2)).operation, "plan");
    assert.equal(result(call(["machine", "schema"], 2)).operation, null);
    const setup = result(call(["machine", "convert", "--request", requestFile], 3, { env: { ...environment, PATH: "" } }));
    assert.equal(setup.state, "setup-failed");
    await checkStdinStop(result);
    process.stdout.write("Installed-result shape, strict JSON, bounded input and Stop with stdin still open passed.\n");
}

async function exactRace({ result, json }, { inputs, exact, requestFile, converted }) {
    const race = makeRequest(inputs, exact("race"));
    fs.writeFileSync(requestFile, JSON.stringify(race));
    const contenders = await Promise.all([0, 1].map(() => childResult(spawn(process.execPath,
        [artifact, "machine", "convert", "--request", requestFile], { cwd: workspace, env: environment }))));
    assert.deepEqual(contenders.map(({ status }) => status).sort(), [0, 1]);
    const winner = result(contenders.find(({ status }) => status === 0));
    const loser = result(contenders.find(({ status }) => status === 1));
    assert.equal(winner.documents[0].output, path.join(converted, "race.pdf"));
    assert.ok([...loser.issues, ...loser.documents.flatMap(({ issues }) => issues)].some(({ code }) => code === "output-exists"));
    verifyPdf(winner.documents[0].output, 2);
    verifyRaceRecovery(loser, path.join(home, "Downloads"), "race.pdf", 2);
    fs.mkdirSync(path.join(converted, "directory.pdf"));
    assert.equal(json("convert", makeRequest(inputs, exact("directory")), 1).issues[0].code, "output-exists");
    if (process.platform !== "win32") {
        fs.symlinkSync("absent.pdf", path.join(converted, "link.pdf"));
        assert.equal(json("convert", makeRequest(inputs, exact("link")), 1).issues[0].code, "output-exists");
        assert.equal(fs.readlinkSync(path.join(converted, "link.pdf")), "absent.pdf");
    }
    process.stdout.write("Two-process exact claim and occupied file, directory and symlink behavior passed.\n");
}

function strictInputs({ json }, { inputs, exact, converted }) {
    const strictRequest = makeRequest(["missing.jpg", ...inputs], exact("partial"));
    const strict = json("convert", strictRequest, 1);
    assert.equal(strict.issues[0].code, "input-refused");
    assert.equal(strict.documents.length, 0);
    assert.ok(!fs.existsSync(path.join(converted, "partial.pdf")));
    const partial = json("convert", { ...strictRequest, allowPartial: true }, 1);
    assert.equal(partial.rejected.length, 1);
    verifyPdf(partial.documents[0].output, 2);
}

async function observedPlan(request, result, context) {
    const response = await runChild(process.execPath, [artifact, "machine", "plan", "--request", "-"],
        { cwd: workspace, env: environment, input: JSON.stringify(request), timeout: 60000 });
    const diagnostics = { context, cwd: workspace, files: path.join(workspace, "materials", "converted") };
    assertCompleted(response, diagnostics);
    if (response.status !== 0) { assert.fail(failure(response, diagnostics)); }
    return result(response, 0);
}

function checkGivenOrder(json, exact, { ten, two, orderRoot }) {
    const given = json("convert", makeRequest(["order/photo10.jpg", "order/photo2.jpg", "order/z-copy.jpg"], exact("given"), { order: "given" }), 0);
    assert.ok(pageColor(given.documents[0].output, 1)[2] > 135);
    assert.deepEqual(given.duplicates, [{ path: path.join(orderRoot, "z-copy.jpg"), admitted: two, kind: "image" }]);
    assert.deepEqual(given.documents[0].sources, [ten, two]);
    verifyPdf(given.documents[0].output, 2);
}

async function ordering({ json, result }, { front, rear, exact }) {
    const orderRoot = path.join(workspace, "order");
    fs.mkdirSync(path.join(orderRoot, "nested"), { recursive: true });
    const ten = path.join(orderRoot, "photo10.jpg");
    const two = path.join(orderRoot, "photo2.jpg");
    fs.copyFileSync(front, two);
    fs.copyFileSync(rear, ten);
    fs.copyFileSync(front, path.join(orderRoot, "nested", "inside.jpg"));
    fs.copyFileSync(front, path.join(orderRoot, ".hidden.jpg"));
    fs.linkSync(two, path.join(orderRoot, "z-copy.jpg"));
    fs.linkSync(two, path.join(orderRoot, "a-unsupported.txt"));
    const immediate = await observedPlan(makeRequest(["order"], exact("immediate")), result, "immediate-folder ordering plan");
    assert.deepEqual(immediate.plan.documents[0].sources, [two, ten]);
    assert.deepEqual(immediate.duplicates, [{ path: path.join(orderRoot, "z-copy.jpg"), admitted: two, kind: "image" }]);
    assert.deepEqual(immediate.skipped, [
        { path: path.join(orderRoot, ".hidden.jpg"), code: "hidden" },
        { path: path.join(orderRoot, "a-unsupported.txt"), code: "unsupported-format" },
        { path: path.join(orderRoot, "nested"), code: "recursion-disabled" }
    ]);
    const recursive = json("plan", makeRequest(["order/nested", "order"], exact("recursive"), { recursive: true }), 0);
    assert.equal(recursive.duplicates.length, 2);
    assert.equal(recursive.plan.documents[0].sources.length, 3);
    const natural = json("convert", makeRequest(["order/photo10.jpg", "order/photo2.jpg"], exact("natural")), 0);
    assert.ok(pageColor(natural.documents[0].output, 1)[0] > 190);
    checkGivenOrder(json, exact, { ten, two, orderRoot });
    assert.equal(json("plan", makeRequest(["order"], exact("folder"), { order: "given" }), 1).rejected[0].code, "given-order-folder");
    assert.equal(json("plan", makeRequest(["file://host/photo.png", "order/a-unsupported.txt", "order/photo2.jpg"], exact("bad")), 1).plan.documents[0].sources[0], two);
    process.stdout.write("Natural and given page order, duplicate identities, folder depth and strict vs partial input passed.\n");
}
function naming({ json }, { front, converted }) {
    const names = path.join(workspace, "names");
    fs.mkdirSync(names);
    const png = (name) => fs.writeFileSync(path.join(names, name), pngFixtures().still);
    fs.copyFileSync(front, path.join(names, "photo.jpg"));
    png("photo.png");
    png("photo-jpg.png");
    png("photo-jpg 2.png");
    const separate = makeRequest(["names"], { kind: "directory", path: "materials/converted" });
    const approximate = json("plan", separate, 0).plan;
    assert.ok(approximate.documents.every(({ target }) => target.kind === "exact-directory" && target.occupancy === "available"));
    fs.writeFileSync(approximate.documents[0].target.path, "keep");
    const named = json("convert", separate, 0);
    assert.equal(fs.readFileSync(approximate.documents[0].target.path, "utf8"), "keep");
    const filenames = named.documents.map(({ output }) => path.basename(output));
    assert.deepEqual(filenames, ["photo-jpg 2 2.pdf", "photo-jpg.pdf", "photo.pdf", "photo 2.pdf"]);
    assert.equal(fs.readdirSync(names).length, 4);
    assert.ok(!fs.readdirSync(converted).some((name) => name.startsWith(".ImageFilesToPDF")));
    process.stdout.write("Secondary collisions use deterministic filenames in the destination namespace.\n");
}
function taggedSource() {
    const tagged = path.join(workspace, "tagged.jpg");
    jpeg(tagged, "#df2430");
    const canaries = ["SYNTHETIC_EXIF", "SYNTHETIC_XMP", "SYNTHETIC_IPTC", "SYNTHETIC_COMMENT"];
    tool("exiftool", ["-overwrite_original", `-Make=${canaries[0]}`, "-GPSLatitude=12.34", "-GPSLatitudeRef=N",
        "-GPSLongitude=23.45", "-GPSLongitudeRef=E", `-XMP-dc:Description=${canaries[1]}`, `-IPTC:Caption-Abstract=${canaries[2]}`,
        `-Comment=${canaries[3]}`, tagged]);
    const metadata = tool("exiftool", ["-GPSLatitude", "-GPSLongitude", "-Make", "-XMP-dc:Description", "-IPTC:Caption-Abstract", "-Comment", tagged]).toString();
    for (const marker of [...canaries, "GPS Latitude", "GPS Longitude"]) { assert.ok(metadata.includes(marker)); }
    return { tagged, canaries, original: fs.readFileSync(tagged) };
}
function imageMetadata({ json }, { exact }) {
    const { tagged, canaries, original } = taggedSource();
    for (const policy of ["strip", "preserve"]) {
        const metadataRun = json("convert", makeRequest([tagged], exact(policy),
            { settings: policy === "preserve" ? { imageMetadata: policy } : {} }), 0);
        const [{ output, embeddedSourceMetadata }] = metadataRun.documents;
        assert.equal(embeddedSourceMetadata, policy === "preserve" ? 1 : 0);
        verifyPdf(output, 1);
        const prefix = path.join(workspace, policy);
        tool("pdfimages", ["-j", output, prefix]);
        const embedded = fs.readFileSync(`${prefix}-000.jpg`);
        if (policy === "preserve") { assert.deepEqual(embedded, original); }
        else {
            assert.notDeepEqual(embedded, original);
            for (const marker of canaries) {
                assert.ok(!embedded.includes(marker));
                assert.ok(!fs.readFileSync(output).includes(marker));
            }
            assert.equal(tool("exiftool", ["-s3", "-GPSLatitude", "-GPSLongitude", `${prefix}-000.jpg`]).toString(), "");
        }
        assert.ok(pageColor(output, 1)[0] > 190);
    }
    assert.deepEqual(fs.readFileSync(tagged), original);
    return original;
}
function jpegTrailer({ json }, { exact }, original) {
    const motion = path.join(workspace, "motion.jpg");
    const trailer = Buffer.from("Synthetic motion-photo trailer");
    fs.writeFileSync(motion, Buffer.concat([original, trailer]));
    const preserved = json("convert", makeRequest([motion], exact("motion"), { settings: { imageMetadata: "preserve" } }), 0);
    const [{ output }] = preserved.documents;
    const prefix = path.join(workspace, "motion-extracted");
    tool("pdfimages", ["-j", output, prefix]);
    assert.deepEqual(fs.readFileSync(`${prefix}-000.jpg`), original);
    assert.ok(!fs.readFileSync(output).includes(trailer));
    process.stdout.write("Verified JPEG metadata policy and omission of the trailer.\n");
}
function decoderWarning({ json }, { exact }) {
    const sample = path.join(__dirname, "fixtures", "jpeg-warning-not-forwarded.jpg");
    const source = path.join(workspace, "decoder-warning.jpg");
    fs.copyFileSync(sample, source);
    const reported = spawnSync("vips", ["avg", `${source}[fail-on=warning]`], { encoding: "utf8" });
    assert.ifError(reported.error);
    assert.notEqual(reported.status, null);
    const request = makeRequest([source], exact("decoder-warning"), { settings: { imageMetadata: "preserve" } });
    const { documents: [document] } = json("convert", request, reported.status === 0 ? 0 : 1);
    if (reported.status === 0) { assert.ok(fs.statSync(document.output).size > 0); }
    else { assert.equal(document.issues[0].code, "damaged"); }
}

function orientedImage({ json }, { exact }) {
    const source = path.join(workspace, "oriented.jpg");
    jpeg(source, "#df2430");
    tool("exiftool", ["-overwrite_original", "-Orientation#=6", "-Comment=SYNTHETIC_ROTATED", source]);
    assert.equal(tool("exiftool", ["-s3", "-Orientation#", source]).toString().trim(), "6");
    const original = fs.readFileSync(source);
    for (const policy of ["preserve", "strip"]) {
        const request = makeRequest([source], exact(`oriented-${policy}`), { settings: { imageMetadata: policy } });
        const { documents: [{ output }] } = json("convert", request, 0);
        const prefix = path.join(workspace, `encoded-${policy}`);
        tool("pdfimages", ["-j", output, prefix]);
        const embedded = fs.readFileSync(`${prefix}-000.jpg`);
        assert.notDeepEqual(embedded, original);
        assert.ok(!embedded.includes("SYNTHETIC_ROTATED"));
        const [patchRed, patchGreen] = pageColor(output, 1, "225 50");
        const [baseRed, baseGreen] = pageColor(output, 1, "80 50");
        assert.ok(patchRed > 190 && patchGreen > 160 && baseRed > 170 && baseGreen < 100);
        assert.ok(pageColor(output, 1, "20 50").every((channel) => channel > 245), "rotated image keeps its page margins");
    }
    assert.deepEqual(fs.readFileSync(source), original);
    process.stdout.write("Both policies preserve visible color, rotation and page placement for an ineligible JPEG.\n");
}

async function run() {
    const cli = transport();
    const files = fixture();
    exactCase(cli, files);
    await strictTransport(cli, files);
    await exactRace(cli, files);
    strictInputs(cli, files);
    await ordering(cli, files);
    hiddenSelection({ ...cli, workspace, verifyPdf }, files);
    exactFilename(cli, files);
    naming(cli, files);
    if (process.platform === "darwin") {
        jpegTrailer(cli, files, imageMetadata(cli, files));
        orientedImage(cli, files);
        decoderWarning(cli, files);
    }
}

run().then(() => fs.rmSync(temporary, { recursive: true, force: true }), (error) => {
    process.stderr.write(`Redesign fixtures retained at ${temporary}\n${error.stack}\n`);
    process.exitCode = 1;
});
