"use strict";

const assert = require("node:assert/strict");
const { execFile, execFileSync } = require("node:child_process");
const { Buffer } = require("node:buffer");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const { promisify } = require("node:util");
const { crc32 } = require("node:zlib");
const { conversionOperations } = require("../../../src/backend/conversion.js");
const { OperationError } = require("../../../src/core/errors.js");
const { inspectPng } = require("../../../src/core/png-count.js");
const { sourceIssues } = require("../../../src/core/source-policy.js");
const { rgb16Png } = require("../../integration/lib/png-fixtures.cjs");

const native = (tool, argv) => execFileSync(tool, argv, { encoding: "utf8" }).trim();

function colorFixture(root) {
    const run = promisify(execFile);
    const conversion = conversionOperations({
        fits: () => true,
        toolPath: (file) => file,
        async run([exe, ...args], label, { env, timeoutMs }) {
            try { return (await run(exe, args, { env: { ...process.env, ...env }, timeout: timeoutMs })).stdout; }
            catch (error) { throw new OperationError(label, { cause: error, diagnostic: { message: error.stderr?.trim() ?? error.message } }); }
        },
        verifyFile: (file) => assert.ok(fs.statSync(file).size > 0)
    }, { vips: "vips", vipsheader: "vipsheader" });
    const sources = { pngPictures(file) {
        const data = fs.readFileSync(file);
        return inspectPng({ read: (offset, length) => data.subarray(offset, offset + length), checksum: crc32 }, data.length);
    } };
    const location = (name) => path.join(root, `${name}.png`);
    const facts = (file) => conversion.inspectOne(sources, { path: file, prefix: () => fs.readFileSync(file).subarray(0, 8) });
    return {
        location, facts,
        async normalize(name) {
            const input = location(name);
            const source = await facts(input);
            assert.deepEqual(sourceIssues(source), []);
            const output = location(`${name}-page`);
            const report = await conversion.prepareImage({ captured: { path: input }, source, page: { path: output, encoding: "png",
                placement: { widthPixels: source.width, heightPixels: source.height } }, settings: { background: "#000000" },
            remove: fs.unlinkSync });
            const values = Array.from({ length: source.width }, (unused, index) =>
                native("vips", ["getpoint", output, String(index), "0"]).split(/\s+/u).map(Number)).flat();
            return { report, values };
        }
    };
}

function embeddedProfile(file) {
    const bytes = fs.readFileSync(file);
    for (let start = 8; start < bytes.length;) {
        const length = bytes.readUInt32BE(start);
        if (bytes.toString("ascii", start + 4, start + 8) === "iCCP") { return bytes.subarray(start + 8, start + 8 + length); }
        start += length + 12;
    }
    throw new Error(`No ICC chunk in ${file}.`);
}

test("SDR Display P3 cICP takes priority over ICC and converts pixels at 16-bit depth", async () => {
    using scratch = fs.mkdtempDisposableSync(path.join(os.tmpdir(), "iftp-source-color-"));
    const { location, facts, normalize } = colorFixture(scratch.path);
    const samples = [26214, 39321, 22937, 45875, 29491, 39321];
    // W3C CSS Color 4: inverse sRGB curve, Display P3-to-XYZ D65,
    // XYZ-to-linear-sRGB matrix and forward sRGB curve, rounded to 16 bits.
    const expected = [21875, 39756, 20868, 48637, 28529, 39827];
    fs.writeFileSync(location("plain"), rgb16Png([samples]));
    native("vips", ["copy", location("plain"), `${location("srgb-icc")}[profile=srgb]`]);
    native("vips", ["copy", location("plain"), `${location("p3-icc")}[profile=p3]`]);
    const icc = ["iCCP", embeddedProfile(location("srgb-icc"))];
    const cicp = ["cICP", Buffer.from([12, 13, 0, 1])];
    fs.writeFileSync(location("cicp"), rgb16Png([samples], [cicp]));
    fs.writeFileSync(location("conflict"), rgb16Png([samples], [cicp, icc]));
    fs.writeFileSync(location("unknown"), rgb16Png([samples], [["cICP", Buffer.from([12, 255, 0, 1])]]));
    const unknown = await facts(location("unknown"));
    assert.deepEqual([(await facts(location("plain"))).pngCicp, unknown.pngCicp], [undefined, 0x0cff0001]);
    assert.equal(sourceIssues(unknown)[0].messageId, "sourceUnsupportedPngColor");
    const conflict = await facts(location("conflict"));
    assert.deepEqual([conflict.pngCicp, conflict.pngIcc, conflict.icc], [0x0c0d0001, true, true]);
    const agrees = (values) => values.length === expected.length && values.every((value, index) => Math.abs(value - expected[index]) <= 48);
    assert.deepEqual(await normalize("plain"), { report: {}, values: samples });
    assert.equal(agrees(samples), false);
    assert.equal(agrees((await normalize("srgb-icc")).values), false, "The conflicting ICC intentionally represents a different interpretation.");
    for (const name of ["p3-icc", "cicp", "conflict"]) {
        const { report, values } = await normalize(name);
        assert.deepEqual(report, { colorSpace: "srgb" });
        assert.ok(agrees(values), `${name}: ${values} vs ${expected}`);
    }
});

function hlgToSrgb(codes) {
    // BT.2100 inverse HLG OETF and OOTF for a 1000-nit display,
    // then BT.2408 reference white and the BT.2020 to linear sRGB matrix.
    const [red, green, blue] = codes.map((code) => {
        const signal = code / 65535;
        return signal <= 0.5 ? signal ** 2 / 3 : (Math.exp((signal - 0.55991073) / 0.17883277) + 0.28466892) / 12;
    });
    const luminance = 0.2627 * red + 0.678 * green + 0.0593 * blue;
    const exposure = (1000 / 203) * luminance ** 0.2;
    const rgb = [1.660491 * red - 0.587641 * green - 0.072850 * blue,
        -0.124550 * red + 1.132900 * green - 0.008350 * blue,
        -0.018151 * red - 0.100579 * green + 1.118730 * blue];
    return rgb.map((sample) => {
        const linear = Math.min(1, Math.max(0, exposure * sample));
        const signal = linear <= 0.0031308 ? 12.92 * linear : 1.055 * linear ** (1 / 2.4) - 0.055;
        return Math.round(65535 * signal);
    });
}

test("full-range BT.2020 HLG is converted to SDR at original depth, and narrow-range HLG is refused", async () => {
    using scratch = fs.mkdtempDisposableSync(path.join(os.tmpdir(), "iftp-source-hlg-"));
    const { location, facts, normalize } = colorFixture(scratch.path);
    const codes = [[32768, 32768, 32768], [40000, 40000, 40000], [28000, 39000, 35000], [56000, 42000, 36000], [65535, 65535, 65535]];
    const samples = codes.flat();
    fs.writeFileSync(location("hlg"), rgb16Png([samples], [["cICP", Buffer.from([9, 18, 0, 1])]]));
    fs.writeFileSync(location("narrow"), rgb16Png([samples], [["cICP", Buffer.from([9, 18, 0, 0])]]));
    assert.equal(sourceIssues(await facts(location("narrow")))[0].messageId, "hdrPngEncodingUnsupported");
    const expected = codes.flatMap(hlgToSrgb);
    const { values, report } = await normalize("hlg");
    assert.deepEqual(report, { colorSpace: "srgb" });
    values.forEach((value, index) => assert.ok(Math.abs(value - expected[index]) <= 4, `${values} vs ${expected}`));
    assert.deepEqual(values.slice(-3), [65535, 65535, 65535]);
});
