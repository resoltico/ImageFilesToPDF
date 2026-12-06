"use strict";

const assert = require("node:assert/strict");
const { spawnSync } = require("node:child_process");
const { Buffer } = require("node:buffer");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const { parseReceipt } = require("../../integration/lib/receipt.cjs");

const fixtures = path.resolve(__dirname, "../../integration/fixtures/source-structure");
const cli = process.env.IFTP_TEST_CLI ?? path.resolve(__dirname, "../../../dist/Image-Files-to-PDF.cjs");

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
        schemaVersion: 2, contract: "image-files-to-pdf/request/destination",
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
        schemaVersion: 2, contract: "image-files-to-pdf/request/destination", inputs: [inputs],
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
