"use strict";

const assert = require("node:assert/strict");
const { Buffer } = require("node:buffer");
const { execFileSync, spawnSync } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const { pathToFileURL } = require("node:url");
const { pngFixtures } = require("./lib/png-fixtures.cjs");
const { parseReceipt } = require("./lib/receipt.cjs");

const cli = process.env.IFTP_TEST_CLI ?? path.resolve(__dirname, "../../dist/Image-Files-to-PDF.cjs");

function fixture(context, temporary = os.tmpdir()) {
    const scratch = fs.mkdtempSync(path.join(temporary, "iftp-foundations-"));
    const root = fs.realpathSync(scratch);
    context.after(() => fs.rmSync(scratch, { recursive: true, force: true }));
    const home = path.join(root, "home");
    const config = path.join(root, "config");
    const downloads = path.join(home, "Downloads");
    fs.mkdirSync(downloads, { recursive: true });
    fs.mkdirSync(config);
    fs.writeFileSync(path.join(config, "user-dirs.dirs"), `XDG_DOWNLOAD_DIR="${downloads}"\n`);
    const state = path.join(home, "state");
    const env = { ...process.env, HOME: home, XDG_CONFIG_HOME: config, XDG_STATE_HOME: state };
    const exact = (name) => ({ kind: "file", path: path.join(root, name) });
    function machine(operation, request, status, extra = {}) {
        const input = JSON.stringify({ schemaVersion: 2, contract: "image-files-to-pdf/request/destination", destination: { kind: "beside-sources", mode: "combined" }, ...request });
        const child = spawnSync(process.execPath, [cli, "machine", operation, "--request", "-"],
            { cwd: root, env: { ...env, ...extra }, input, encoding: "utf8", timeout: 60000 });
        assert.ifError(child.error);
        assert.equal(child.status, status, child.stderr + child.stdout);
        return parseReceipt(child.stdout);
    }
    function source(name) {
        const pathname = path.join(root, name);
        fs.writeFileSync(pathname, pngFixtures().still);
        return pathname;
    }
    return { root, home, state, downloads, exact, machine, source };
}

function pages(file, count) {
    const output = execFileSync("pdfinfo", [file], { encoding: "utf8" });
    assert.equal(Number(/^Pages:\s+(?<pages>\d+)/mu.exec(output)?.groups.pages), count);
}

test("advisory paths resolve in order, keep original spelling and leave storage alone", (context) => {
    const { root, home, state, exact, machine, source } = fixture(context);
    const first = source("page٢.png");
    const second = source("page١٠.png");
    fs.mkdirSync(path.join(root, "directory"));
    const placed = exact("new.pdf");
    const uri = pathToFileURL(root).href;
    const plan = machine("plan", { inputs: ["directory/../page١٠.png", first], destination: { ...placed, path: "directory/../new.pdf" } }, 0, { LC_ALL: "C" });
    assert.deepEqual(plan.plan.documents[0].sources, [first, second]);
    assert.deepEqual(plan.plan.documents[0].target, { kind: "exact-file", path: placed.path, occupancy: "available", claimHint: "unknown" });
    const localized = machine("plan", { inputs: [first, second], destination: placed }, 0, { LC_ALL: "ar_EG.UTF-8" });
    assert.deepEqual(localized, plan);
    const refused = machine("plan", { inputs: ["missing/../page٢.png", `${uri}/missing/%2e%2e/page١٠.png`] }, 1);
    assert.deepEqual(refused.rejected.map(({ code }) => code), ["not-a-path", "not-a-path"]);
    const badTarget = machine("plan", { inputs: [first], destination: { kind: "file", path: `${uri}/missing/%2e%2e/new.pdf` } }, 2);
    assert.equal(badTarget.issues[0].code, "destination-missing");
    const workspace = process.platform === "darwin" ? path.join(home, "Library", "Application Support", "Image Files to PDF") : state;
    const unchanged = () => {
        assert.ok(!fs.existsSync(workspace), "an advisory plan must not create owned workspace state");
        assert.deepEqual(fs.readdirSync(root).sort(), ["config", "directory", "home", "page١٠.png", "page٢.png"].sort());
    };
    fs.mkdirSync(path.join(home, ".cache", "rosetta"), { recursive: true });
    unchanged();
    for (const directory of [workspace, path.join(root, ".ImageFilesToPDF-probe")]) {
        fs.mkdirSync(directory, { recursive: true });
        assert.throws(unchanged, { code: "ERR_ASSERTION" });
        fs.rmdirSync(directory);
    }
    unchanged();
});

test("both conversion policies refuse a two-primary-picture JPEG before publication", (context) => {
    const { root, exact, machine } = fixture(context);
    const mpo = path.join(root, "album.jpg");
    execFileSync("python3", [path.join(__dirname, "lib/make-mpo.py"), mpo]);
    const loader = execFileSync("vipsheader", ["-f", "vips-loader", mpo], { encoding: "utf8" }).trim();
    assert.equal(loader, "jpegload", "the fixture must exercise the ordinary JPEG loader");
    for (const [operation, imageMetadata] of [["plan", "strip"], ["convert", "strip"], ["convert", "preserve"]]) {
        const placement = exact(`${operation}-${imageMetadata}.pdf`);
        const receipt = machine(operation, { inputs: [mpo], destination: placement, settings: { imageMetadata } }, 1);
        assert.equal(receipt.rejected[0].code, "multiple-images");
        assert.match(receipt.rejected[0].reason, /2 images/u);
        assert.deepEqual(operation === "plan" ? receipt.plan.documents : receipt.documents, []);
        assert.ok(!fs.existsSync(placement.path));
    }
    const jpeg = path.join(root, "regular.jpg");
    execFileSync("vips", ["black", jpeg, "64", "48", "--bands", "3"]);
    const concatenated = path.join(root, "unindexed.jpg");
    const bytes = fs.readFileSync(jpeg);
    fs.writeFileSync(concatenated, Buffer.concat([bytes, bytes]));
    const planned = machine("plan", { inputs: [concatenated] }, 0);
    assert.deepEqual(planned.plan.documents.map(({ sources }) => sources), [[concatenated]]);
    const control = machine("convert", { inputs: [jpeg], destination: exact("regular.pdf") }, 0);
    pages(control.documents[0].output, 1);
});

test("numbered names preserve the chosen directory and whole graphemes", (context) => {
    const { root, machine, source } = fixture(context);
    const output = path.join(root, "chosen");
    fs.mkdirSync(output);
    const accent = "e\u0301";
    const inputs = [source(`${"a".repeat(244)}${accent}.png`), source(`${"b".repeat(243)}${accent}.png`)];
    const original = path.join(output, `${"a".repeat(244)}.pdf`);
    fs.writeFileSync(original, "untouched");
    const result = machine("convert", { inputs, destination: { kind: "directory", path: output } }, 0);
    const expected = [`${"a".repeat(244)} 2.pdf`, `${"b".repeat(243)}${accent}.pdf`];
    const actual = fs.readdirSync(output);
    assert.deepEqual(result.documents.map(({ output: file }) => path.basename(file).normalize("NFC")), expected.map((file) => file.normalize("NFC")));
    for (const { output: file } of result.documents) {
        assert.ok(actual.includes(path.basename(file)));
        assert.ok(Buffer.byteLength(path.basename(file)) <= 255);
        pages(file, 1);
    }
    assert.equal(fs.readFileSync(original, "utf8"), "untouched");
    assert.equal(actual.length, 3);
});

test("read-only inputs use Downloads per PDF and an exact save ignores that route", {
    skip: process.getuid?.() === 0 || process.platform === "win32"
}, (context) => {
    const { root, downloads, machine, source, exact } = fixture(context);
    const album = path.join(root, "album");
    fs.mkdirSync(album);
    source("album/first.png");
    source("album/second.png");
    const writable = source("writable.png");
    fs.chmodSync(album, 0o555);
    try {
        assert.throws(() => fs.writeFileSync(path.join(album, "control"), ""), { code: "EACCES" });
        const result = machine("convert", { inputs: [album, writable], destination: { kind: "beside-sources", mode: "separate" } }, 1);
        assert.equal(result.documents.length, 3);
        assert.deepEqual(result.documents.slice(0, 2).map(({ recovery }) => path.dirname(recovery)), [downloads, downloads]);
        for (const { recovery, output } of result.documents) { pages(recovery ?? output, 1); }
        assert.equal(result.documents[2].output, path.join(root, "writable.pdf"));
        fs.chmodSync(downloads, 0);
        const exactResult = machine("convert", { inputs: [writable], destination: exact("exact.pdf") }, 0);
        pages(exactResult.documents[0].output, 1);
        const fallback = machine("convert", { inputs: [album], destination: { kind: "beside-sources", mode: "separate" } }, 1);
        for (const { recovery } of fallback.documents) {
            assert.notEqual(path.dirname(recovery), downloads);
            pages(recovery, 1);
        }
    } finally {
        fs.chmodSync(downloads, 0o700);
        fs.chmodSync(album, 0o700);
    }
});

test("selected folder aliases retain first-operand provenance", (context) => {
    const { root, machine, source } = fixture(context);
    const populated = path.join(root, "Photos");
    const populatedAlias = path.join(root, "photos");
    const empty = path.join(root, "Empty");
    const emptyAlias = path.join(root, "empty");
    fs.mkdirSync(populated);
    source("Photos/photo.png");
    fs.mkdirSync(empty);
    const same = fs.existsSync(populatedAlias);
    if (!same) {
        fs.mkdirSync(populatedAlias);
        source("photos/photo.png");
        fs.mkdirSync(emptyAlias);
    }
    const result = machine("plan", { inputs: [populatedAlias, populated, emptyAlias, empty], allowPartial: true }, 1);
    assert.deepEqual(result.duplicates, same ? [
        { path: populated, admitted: populatedAlias, kind: "folder" },
        { path: empty, admitted: emptyAlias, kind: "folder" }
    ] : []);
    assert.equal(result.plan.documents[0].sources.length, same ? 1 : 2);
    assert.deepEqual(result.rejected.map(({ code }) => code), same ? ["empty-folder"] : ["empty-folder", "empty-folder"]);
    if (same) { assert.deepEqual(result.plan.documents[0].sources, [path.join(populatedAlias, "photo.png")]); }
});

test("plain PNG is admitted and every APNG arrangement is refused in plan and conversion", (context) => {
    const { root, exact, machine } = fixture(context);
    const { still, oneFrame, twoFrames, separateDefault } = pngFixtures();
    const names = { still, oneFrame, twoFrames, separateDefault };
    for (const [name, bytes] of Object.entries(names)) { fs.writeFileSync(path.join(root, `${name}.png`), bytes); }
    for (const verb of ["plan", "convert"]) {
        const input = { inputs: Object.keys(names).map((name) => `${name}.png`), destination: exact("classified.pdf"), allowPartial: true };
        const result = machine(verb, input, 1);
        assert.deepEqual(result.rejected.map(({ name, code }) => [name, code]).sort(), [
            ["oneFrame.png", "multiple-images"], ["separateDefault.png", "multiple-images"], ["twoFrames.png", "multiple-images"]
        ]);
        const [document] = verb === "plan" ? result.plan.documents : result.documents;
        assert.deepEqual(document.sources, [path.join(root, "still.png")]);
    }
    pages(exact("classified.pdf").path, 1);
});

test("the WebP loader cannot turn a one-frame animation into an admitted still", (context) => {
    const { root, exact, machine, source } = fixture(context);
    const png = source("graph.png");
    const still = path.join(root, "still.webp");
    execFileSync("vips", ["copy", png, `${still}[keep=none]`]);
    const chunks = fs.readFileSync(still).subarray(12);
    const riffChunk = (name, data) => {
        const head = Buffer.alloc(8);
        head.write(name);
        head.writeUInt32LE(data.length, 4);
        return Buffer.concat([head, data, Buffer.alloc(data.length % 2)]);
    };
    const animation = Buffer.from("02000000000000000000", "hex");
    const frame = Buffer.concat([Buffer.from("00000000000000000000000064000000", "hex"), chunks]);
    const webp = Buffer.concat([Buffer.from("RIFF0000WEBP"), riffChunk("VP8X", animation),
        riffChunk("ANIM", Buffer.alloc(6)), riffChunk("ANMF", frame)]);
    webp.writeUInt32LE(webp.length - 8, 4);
    const animated = path.join(root, "animated.webp");
    fs.writeFileSync(animated, webp);
    assert.equal(execFileSync("vipsheader", ["-f", "vips-loader", animated], { encoding: "utf8" }).trim(), "webpload");
    for (const verb of ["plan", "convert"]) {
        const result = machine(verb, { inputs: [animated, still], destination: exact("webp.pdf"), allowPartial: true }, 1);
        assert.equal(result.rejected[0]?.code, "multiple-images");
        assert.deepEqual((result.plan?.documents ?? result.documents)[0].sources, [still]);
    }
});

function directoryIdentity(file) {
    const stat = fs.lstatSync(file, { bigint: true });
    return [stat.dev, stat.ino];
}

function ancestorSpelling(root, album, variant) {
    if (variant === "case") { return path.join(root, "album"); }
    if (variant === "system") { return path.join("/tmp", path.basename(root), "Album"); }
    return album;
}

function overlappingSelection(context, variant) {
    const { root, home, state, machine, source } = fixture(context, variant === "system" ? "/tmp" : os.tmpdir());
    const album = path.join(root, "Album");
    const inner = path.join(album, "Inner");
    fs.mkdirSync(inner, { recursive: true });
    source("Album/Inner/page2.png");
    source("Album/Inner/page10.png");
    const ancestor = ancestorSpelling(root, album, variant);
    if (!fs.existsSync(ancestor)) { context.skip("Requires a case-insensitive test volume."); return null; }
    assert.deepEqual(directoryIdentity(ancestor), directoryIdentity(album));
    const workspace = process.platform === "darwin" ? path.join(home, "Library", "Application Support", "Image Files to PDF") : state;
    const occupied = path.join(album, "page2.pdf");
    fs.writeFileSync(occupied, "pre-existing bytes");
    const request = (inputs) => ({ inputs, recursive: true, destination: { kind: "beside-sources", mode: "separate" } });
    return { root, album, inner, ancestor, reportedAncestor: variant === "system" ? album : ancestor, machine, occupied, workspace, request };
}

function checkAliasPlan({ album, inner, ancestor, reportedAncestor, machine, workspace, request }) {
    for (const inputs of [[ancestor, inner], [inner, ancestor]]) {
        const { plan: { documents } } = machine("plan", request(inputs), 0);
        const names = ["page2", "page10"];
        assert.deepEqual(documents.map(({ target }) => target.path), names.map((name) => path.join(reportedAncestor, `${name}.pdf`)));
        assert.deepEqual(documents.map(({ sources }) => sources), names.map((name) => [path.join(reportedAncestor, "Inner", `${name}.png`)]));
        assert.deepEqual(documents.map(({ target }) => target.occupancy), ["occupied", "available"]);
        assert.ok(!fs.existsSync(workspace));
        assert.deepEqual(fs.readdirSync(inner).sort(), ["page10.png", "page2.png"]);
        assert.deepEqual(fs.readdirSync(album).sort(), ["Inner", "page2.pdf"]);
    }
}

function checkAliasPublication({ album, inner, ancestor, reportedAncestor, machine, occupied, request }) {
    for (const inputs of [[ancestor, inner], [inner, ancestor]]) {
        const converted = machine("convert", request(inputs), 0);
        assert.deepEqual(converted.documents.map(({ sources }) => sources),
            ["page2.png", "page10.png"].map((name) => [path.join(reportedAncestor, "Inner", name)]));
        assert.deepEqual(converted.documents.map(({ output }) => path.basename(output)), ["page2 2.pdf", "page10.pdf"]);
        assert.deepEqual(converted.documents.map(({ output }) => directoryIdentity(path.dirname(output))),
            [directoryIdentity(album), directoryIdentity(album)]);
        for (const { output } of converted.documents) {
            pages(output, 1);
            fs.unlinkSync(output);
        }
        assert.equal(fs.readFileSync(occupied, "utf8"), "pre-existing bytes");
        assert.deepEqual(fs.readdirSync(inner).sort(), ["page10.png", "page2.png"]);
    }
}

test("ordinary overlapping roots keep the selected ancestor and natural page order", (context) => {
    const overlap = overlappingSelection(context, "ordinary");
    checkAliasPlan(overlap);
    checkAliasPublication(overlap);
});

test("case-alias overlapping roots keep the selected ancestor in both operand orders", (context) => {
    const overlap = overlappingSelection(context, "case");
    if (overlap) {
        const { ancestor, album, inner, machine, request } = overlap;
        checkAliasPlan(overlap);
        for (const [first, second] of [[ancestor, album], [album, ancestor]]) {
            const plan = machine("plan", request([inner, first, second]), 0);
            assert.deepEqual(plan.duplicates.find(({ kind }) => kind === "folder"), { kind: "folder", admitted: first, path: second });
            assert.equal(plan.plan.documents[0].target.path, path.join(first, "page2.pdf"));
        }
        checkAliasPublication(overlap);
    }
});

test("macOS system aliases report the physical ancestor and keep strict and partial decisions", {
    skip: process.platform !== "darwin"
}, (context) => {
    const overlap = overlappingSelection(context, "system");
    checkAliasPlan(overlap);
    checkAliasPublication(overlap);
    const { root, album, inner, ancestor, machine, request } = overlap;
    const inputs = [inner, path.join(root, "missing.png"), ancestor];
    const strict = machine("convert", request(inputs), 1);
    assert.equal(strict.rejected[0].code, "not-a-path");
    assert.deepEqual(fs.readdirSync(album).sort(), ["Inner", "page2.pdf"]);
    const partial = machine("convert", { ...request(inputs), allowPartial: true }, 1);
    assert.equal(partial.rejected[0].code, "not-a-path");
    assert.deepEqual(partial.documents.map(({ output }) => directoryIdentity(path.dirname(output))),
        [directoryIdentity(album), directoryIdentity(album)]);
});
