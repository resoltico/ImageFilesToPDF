"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { buildThumbnailArgv, buildFlattenArgv, buildDecodeArgv } = require("../../../src/backend/commands.js");
const options = { placement: { widthPixels: 600, heightPixels: 300 }, convertToSrgb: true, background: "#8E79E0", quality: 85, intermediate: false };

test("normalization is image-sized, down-only, color-managed and damage-sensitive", () => {
    assert.deepEqual(buildThumbnailArgv("vips", "input", "image.jpg", { ...options, encoding: "jpeg" }), ["vips", "thumbnail", "input", "image.jpg[keep=none,Q=85,background=142 121 224]", "600", "--height=300", "--size=down", "--fail-on=warning", "--output-profile=srgb"]);
    const png = buildThumbnailArgv("vips", "input", "image.png", { ...options, encoding: "png" });
    assert.equal(png[3], "image.png[keep=none]");
    const intermediate = buildThumbnailArgv("vips", "input", "image.v", { ...options, intermediate: true });
    assert.equal(intermediate[3], "image.v");
    assert.ok(!buildThumbnailArgv("vips", "in", "gray.png", { ...options, convertToSrgb: false }).includes("--output-profile=srgb"));
});

test("lossless alpha intermediate is flattened once and metadata is removed at final encode", () => {
    assert.deepEqual(buildFlattenArgv("vips", "input.v", "image.png", { background: "#8E79E0" }), ["vips", "flatten", "input.v", "image.png[keep=none]", "--background=142 121 224"]);
    assert.deepEqual(buildDecodeArgv("vips", "input.jpg"), ["vips", "avg", "input.jpg[fail-on=warning]"]);
});

test("a native output path does not select JPEG saver arguments", () => {
    assert.equal(buildThumbnailArgv("vips", "in", "output.tail", { ...options, encoding: "jpeg" })[3],
        "output.tail[keep=none,Q=85,background=142 121 224]");
});
