"use strict";

const assert = require("node:assert/strict");
const { execFileSync, spawnSync } = require("node:child_process");
const { Buffer } = require("node:buffer");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const { parseReceipt } = require("../../integration/lib/receipt.cjs");
const { pdfObjects, objectStream } = require("../../integration/lib/pdf-fixtures.cjs");

const fixtures = path.resolve(__dirname, "../../integration/fixtures/source-structure");
const cli = process.env.IFTP_TEST_CLI ?? path.resolve(__dirname, "../../../dist/Image-Files-to-PDF.cjs");

test("primary NCLX HDR is refused and SDR remains decoder-dependent", { skip: process.platform === "win32" }, () => {
    using scratch = fs.mkdtempDisposableSync(path.join(os.tmpdir(), "iftp-primary-nclx-"));
    const output = path.join(scratch.path, "result.pdf");
    const request = { schemaVersion: 3, contract: "image-files-to-pdf/request/page-layout", order: "given", allowPartial: true,
        inputs: ["primary-nclx-pq.avif", "primary-nclx-sdr.avif"].map((file) => path.join(fixtures, file)),
        destination: { kind: "file", path: output } };
    const run = spawnSync(process.execPath, [cli, "machine", "convert", "--request", "-"],
        { input: JSON.stringify(request), encoding: "utf8", timeout: 30000 });
    assert.equal(run.status, 1, run.stderr + run.stdout);
    const receipt = parseReceipt(run.stdout);
    assert.deepEqual(receipt.rejected.map(({ name, code }) => [name, code]), [["primary-nclx-pq.avif", "unsupported-content"]]);
    assert.match(receipt.rejected[0].reason, /declares HDR/u);
    const [page] = receipt.documents[0].pageFacts;
    assert.equal(page.colorSpace, "DeviceRGB");
    assert.equal(page.treatment.interpretation, "native");
    assert.deepEqual(page.treatment.heifContainer, { state: "declared", primary: 1,
        signals: [{ kind: "nclx", primaries: 1, transfer: 13, matrix: 1, fullRange: true }] });
    assert.equal(page.treatment.heifCodecSignal, "unexamined");
    execFileSync("qpdf", ["--check", output]);
});

test("structural refusals identify unsupported JPEG coding, animated AVIF and truncated HEIF at admission", () => {
    using scratch = fs.mkdtempDisposableSync(path.join(os.tmpdir(), "iftp-admission-"));
    const { path: root } = scratch;
    const stub = path.join(root, "ftyp-only.heic");
    fs.writeFileSync(stub, Buffer.from("000000186674797068656963000000006d69663168656963", "hex"));
    const expected = {
        "arithmetic.jpg": "unsupported-jpeg-coding",
        "lossless.jpg": "unsupported-jpeg-coding",
        "twelve-bit.jpg": "unsupported-jpeg-coding",
        "animated.avif": "multiple-images",
        "ftyp-only.heic": "damaged"
    };
    const request = path.join(root, "request.json");
    fs.writeFileSync(request, JSON.stringify({
        schemaVersion: 3, contract: "image-files-to-pdf/request/page-layout",
        inputs: [...Object.keys(expected).slice(0, -1).map((name) => path.join(fixtures, name)), stub],
        destination: { kind: "file", path: path.join(root, "result.pdf") }
    }));
    const result = spawnSync(process.execPath, [cli, "machine", "plan", "--request", request], {
        encoding: "utf8", timeout: 60000,
        env: { ...process.env, HOME: root, USERPROFILE: root, LOCALAPPDATA: root, XDG_STATE_HOME: root, XDG_CONFIG_HOME: root }
    });
    assert.ifError(result.error);
    assert.equal(result.status, 1, result.stderr + result.stdout);
    const receipt = parseReceipt(result.stdout);
    assert.deepEqual(Object.fromEntries(receipt.rejected.map(({ name, code }) => [name, code])), expected);
    assert.ok(!fs.existsSync(path.join(root, "result.pdf")));
});

test("folder scans admit jfif, jpe and hif images and remove their extensions from PDF stems", () => {
    using scratch = fs.mkdtempDisposableSync(path.join(os.tmpdir(), "iftp-admission-"));
    const { path: root } = scratch;
    const inputs = path.join(root, "photos");
    fs.mkdirSync(inputs);
    for (const [file, origin] of [["first.jfif", "baseline.jpg"], ["second.jpe", "baseline.jpg"], ["third.hif", "still.heic"]]) {
        fs.copyFileSync(path.join(fixtures, origin), path.join(inputs, file));
    }
    const request = path.join(root, "request.json");
    fs.writeFileSync(request, JSON.stringify({
        schemaVersion: 3, contract: "image-files-to-pdf/request/page-layout", inputs: [inputs],
        destination: { kind: "directory", path: root }
    }));
    const result = spawnSync(process.execPath, [cli, "machine", "plan", "--request", request], {
        encoding: "utf8", timeout: 60000,
        env: { ...process.env, HOME: root, USERPROFILE: root, LOCALAPPDATA: root, XDG_STATE_HOME: root, XDG_CONFIG_HOME: root }
    });
    assert.ifError(result.error);
    assert.equal(result.status, 0, result.stderr + result.stdout);
    const receipt = parseReceipt(result.stdout);
    assert.deepEqual(receipt.rejected, []);
    assert.deepEqual(receipt.plan.documents.map(({ target }) => path.basename(target.path)), ["first.pdf", "second.pdf", "third.pdf"]);
});

function tiff(root, [name, interpretation, bands, sampleFormat]) {
    const native = (operation, ...args) => execFileSync("vips", [operation, ...args]);
    const input = path.join(root, `${name}.v`);
    const cast = path.join(root, `${name}-cast.v`);
    const output = path.join(root, `${name}.tif`);
    native("black", input, "16", "16", `--bands=${bands}`);
    native("cast", input, cast, sampleFormat);
    native("copy", cast, output, `--interpretation=${interpretation}`);
    return output;
}

function withRequest(root, operation, inputs, { allowPartial = false, settings } = {}) {
    const output = path.join(root, `result-${operation}-${allowPartial}.pdf`);
    const result = spawnSync(process.execPath, [cli, "machine", operation, "--request", "-"], {
        encoding: "utf8", timeout: 60000,
        input: JSON.stringify({ schemaVersion: 3, contract: "image-files-to-pdf/request/page-layout",
            inputs, destination: { kind: "file", path: output }, order: "given", allowPartial, settings }),
        env: { ...process.env, HOME: root, USERPROFILE: root, LOCALAPPDATA: root, XDG_STATE_HOME: root, XDG_CONFIG_HOME: root }
    });
    assert.ifError(result.error);
    return { output, status: result.status, receipt: parseReceipt(result.stdout) };
}

test("primary ICC-only and unspecified signaling stay distinct from conflicting declarations", { skip: process.platform === "win32" }, () => {
    using scratch = fs.mkdtempDisposableSync(path.join(os.tmpdir(), "iftp-primary-conflict-"));
    const names = ["primary-icc-only.avif", "primary-color-conflict.avif", "primary-nclx-unspecified.avif"];
    const { output, status, receipt } = withRequest(scratch.path, "convert", names.map((file) => path.join(fixtures, file)), { allowPartial: true });
    assert.equal(status, 1);
    assert.deepEqual(receipt.rejected.map(({ name, code }) => [name, code]), [[names[1], "unsupported-content"]]);
    assert.match(receipt.rejected[0].reason, /unresolved color declarations/u);
    const [{ pageFacts }] = receipt.documents;
    assert.deepEqual(pageFacts.map(({ colorSpace }) => colorSpace), ["DeviceRGB", "DeviceRGB"]);
    assert.deepEqual(pageFacts.map(({ treatment }) => treatment.heifContainer.signals), [
        [{ kind: "icc" }],
        [{ kind: "nclx", primaries: 2, transfer: 2, matrix: 2, fullRange: true }]
    ]);
    execFileSync("qpdf", ["--check", output]);
    const black = objectStream(output, pdfObjects(output).images[1]);
    assert.equal(black.length, 32 * 24 * 3);
    assert.ok(black.every((sample) => sample <= 2));
});

test("a five-channel TIFF is refused at plan and convert while qualified layouts render", () => {
    using scratch = fs.mkdtempDisposableSync(path.join(os.tmpdir(), "iftp-source-layout-"));
    const root = scratch.path;
    const five = tiff(root, ["five", "srgb", 5, "uchar"]);
    const valid = [
        ["cmyk", "cmyk", 4, "uchar"], ["scrgb", "scrgb", 3, "float"],
        ["gray", "b-w", 1, "uchar"], ["gray-alpha", "grey16", 2, "ushort"],
        ["rgb", "srgb", 3, "uchar"], ["rgba", "srgb", 4, "uchar"]
    ].map((layout) => tiff(root, layout));
    const header = execFileSync("vipsheader", ["-f", "bands", "-f", "format", "-f", "interpretation", five], { encoding: "utf8" });
    assert.deepEqual(header.trim().split(/\s+/u), ["5", "((VipsBandFormat)", "VIPS_FORMAT_UCHAR)", "((VipsInterpretation)", "VIPS_INTERPRETATION_sRGB)"]);
    for (const [action, partial] of [["plan", false], ["convert", false], ["convert", true]]) {
        const result = withRequest(root, action, [...valid, five], { allowPartial: partial });
        assert.equal(result.status, 1);
        assert.deepEqual(result.receipt.rejected.map(({ name, stage, code, reason }) => [name, stage, code, reason]),
            [["five.tif", "inspection", "unsupported-content", "This image uses an unsupported channel or sample layout. Export it as RGB or grayscale PNG and try again."]]);
        assert.equal(fs.existsSync(result.output), partial);
        if (partial) { assert.equal(result.receipt.documents[0].pages, valid.length); }
    }
});

test("PDF preserve uses identical bytes for proven JPEG YCbCr and normalizes conflicting Adobe signals", () => {
    using scratch = fs.mkdtempDisposableSync(path.join(os.tmpdir(), "iftp-jpeg-color-"));
    const baseline = fs.readFileSync(path.join(fixtures, "baseline.jpg"));
    const originals = [1, 0].map((transform) => {
        const marker = Buffer.concat([Buffer.from("ffee000e41646f6265006400000000", "hex"), Buffer.from([transform])]);
        const file = path.join(scratch.path, `adobe-${transform}.jpg`);
        fs.writeFileSync(file, Buffer.concat([baseline.subarray(0, 2), marker, baseline.subarray(2)]));
        return file;
    });
    const result = withRequest(scratch.path, "convert", originals, { settings: { imageMetadata: "preserve" } });
    assert.equal(result.status, 0);
    assert.equal(result.receipt.documents[0].embeddedSourceMetadata, 1);
    const { pages } = JSON.parse(execFileSync("qpdf", ["--json", result.output], { encoding: "utf8" }));
    const jpeg = (page) => execFileSync("qpdf", [`--show-object=${page.images[0].object.split(" ")[0]}`, "--raw-stream-data", result.output]);
    assert.deepEqual(jpeg(pages[0]), fs.readFileSync(originals[0]));
    assert.notDeepEqual(jpeg(pages[1]), fs.readFileSync(originals[1]));
});
