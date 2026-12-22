"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");
const {
    buildVipsProbeArgv,
    buildVipsheaderProbeArgv,
    isVipsheaderUsable,
    isVipsThumbnailUsable,
    buildPdfcpuProbeArgv,
    versionProblem
} = require("../../../src/backend/preflight.js");
const { Buffer } = require("node:buffer");
const { crc32 } = require("node:zlib");
const { pngFixtures, pngWithHeaderFields, pngWithExtraChunk } = require("../../integration/lib/png-fixtures.cjs");
const { OperationError } = require("../../../src/core/errors.js");

test("the vips probe uses the flags the pipeline depends on", () => {
    const argv = buildVipsProbeArgv("/opt/homebrew/bin/vips", { input: "/sample/é.png", output: "/sample/qualified.png" });

    assert.ok(argv.includes("--size=down"));
    assert.ok(argv.includes("--fail-on=warning"));
    assert.ok(argv.includes("--output-profile"));
    assert.ok(argv.includes("srgb"));
    assert.deepEqual(argv.slice(2, 4), ["/sample/é.png", "/sample/qualified.png"]);
});

test("the pdfcpu version probe does not load user configuration", () => {
    assert.deepEqual(buildPdfcpuProbeArgv("/opt/homebrew/bin/pdfcpu"),
        ["/opt/homebrew/bin/pdfcpu", "version"]);
});

test("pdfcpu requires a stable release at or above the release floor", () => {
    for (const version of ["0.16.4", "0.16.5", "0.17.0", "1.0.0"]) {
        assert.equal(versionProblem("pdfcpu", `version: v${version}\n commit: Homebrew`) === null, true);
    }
    for (const version of ["0.16.3", "0.16.1", "0.15.99", "0.12.1", "0.16.4-rc.1", "0.17.0-dev"]) {
        assert.equal(versionProblem("pdfcpu", `version: v${version}`) === null, false);
    }
    for (const output of ["", "Segmentation fault", "configuration reset required", "version: v0.16.4junk"]) {
        assert.equal(versionProblem("pdfcpu", output) === null, false);
    }
});

test("vipsheader must read the built-in one-pixel PNG, not merely be executable", () => {
    assert.deepEqual(buildVipsheaderProbeArgv("/opt/vipsheader", "/sample/é.png"), ["/opt/vipsheader", "-f", "width", "/sample/é.png"]);
    assert.equal(isVipsheaderUsable("1\n"), true);
    for (const output of ["", "0", "01", "600", "1 warning", "1\nwarning", null]) {
        assert.equal(isVipsheaderUsable(output), false);
    }
});

test("official pdfcpu version lines need no v prefix", () => {
    assert.equal(versionProblem("pdfcpu", "version: 0.16.4\n commit: 0f5ac76d") === null, true);
    assert.equal(versionProblem("pdfcpu", "version: 0.16.4-rc.1") === null, false);
});

test("the vipsheader probe image is a one-image PNG", () => {
    const { VIPSHEADER_PROBE_IMAGE } = require("../../../src/backend/preflight.js");
    const { inspectPng } = require("../../../src/core/png-count.js");
    const bytes = Buffer.from(VIPSHEADER_PROBE_IMAGE, "base64");
    assert.deepEqual(inspectPng({ read: (position, size) => bytes.subarray(position, position + size), checksum: crc32 }, bytes.length), { kind: "still", count: 1 });
    assert.equal(isVipsThumbnailUsable(bytes, crc32), true);
});

test("thumbnail proof requires both dimensions and a complete PNG with intact chunk CRCs", () => {
    const { VIPSHEADER_PROBE_IMAGE } = require("../../../src/backend/preflight.js");
    const png = Buffer.from(VIPSHEADER_PROBE_IMAGE, "base64");
    const wrongWidth = Buffer.from(png);
    const wrongHeight = Buffer.from(png);
    wrongWidth.writeUInt32BE(2, 16);
    wrongHeight.writeUInt32BE(2, 20);
    for (const changed of [wrongWidth, wrongHeight]) {
        changed.writeUInt32BE(crc32(changed.subarray(12, 29)), 29);
    }
    const badIdat = Buffer.from(png);
    badIdat[42] += 1;
    for (const bytes of [Buffer.alloc(0), Buffer.from("not PNG"), png.subarray(0, -1), badIdat, wrongWidth, wrongHeight, pngFixtures().oneFrame]) {
        assert.equal(isVipsThumbnailUsable(bytes, crc32), false);
    }
});

test("unexpected thumbnail reader faults remain visible", () => {
    for (const fault of [
        Object.assign(new Error("Broken reader."), { evidence: "damaged-source" }),
        new OperationError("Different failure.", { evidence: "unsupported-content" })
    ]) {
        assert.throws(() => isVipsThumbnailUsable({ length: 8, subarray() { throw fault; } }, crc32), (error) => error === fault);
    }
});

test("the thumbnail requires the fixed probe's RGB8 format and critical chunks even with correct CRCs", () => {
    for (const fields of [[16, 2, 0, 0, 0], [8, 0, 0, 0, 0], [8, 3, 0, 0, 0],
        [8, 2, 1, 0, 0], [8, 2, 0, 1, 0], [8, 2, 0, 0, 1]]) {
        assert.equal(isVipsThumbnailUsable(pngWithHeaderFields(fields), crc32), false, fields.join(","));
    }
    assert.equal(isVipsThumbnailUsable(pngWithHeaderFields([8, 3, 0, 0, 0], { includePalette: false }), crc32), false);
    assert.equal(isVipsThumbnailUsable(pngWithExtraChunk("ABCD"), crc32), false);
    assert.equal(isVipsThumbnailUsable(pngWithExtraChunk("AbCD"), crc32), false);
    assert.equal(isVipsThumbnailUsable(pngWithExtraChunk("PLTE", Buffer.alloc(3)), crc32), false);
    assert.equal(isVipsThumbnailUsable(pngWithExtraChunk("aBCD"), crc32), true);
    assert.equal(isVipsThumbnailUsable(pngWithExtraChunk("zBCD"), crc32), true);
});

test("pdfcpu must be at least the minimum version, part by part", () => {
    const output = (version) => `version: v${version}`;
    for (const version of ["0.16.4", "0.16.10", "0.17.0", "1.0.0"]) { assert.equal(versionProblem("pdfcpu", output(version)) === null, true, version); }
    for (const version of ["0.16.3", "0.15.99", "0.9.9"]) { assert.equal(versionProblem("pdfcpu", output(version)) === null, false, version); }
});
