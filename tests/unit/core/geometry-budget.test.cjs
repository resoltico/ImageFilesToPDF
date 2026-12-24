"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { calculatePageGeometry, calculatePlacement } = require("../../../src/core/geometry.js");
const { DEFAULT_SETTINGS } = require("../../../src/core/settings.js");
const { MAXIMUM_RESOLUTION_LIMIT } = require("../../../src/core/limits.js");

test("the chosen ppi stays valid while the actual placed raster is capped", () => {
    assert.equal(MAXIMUM_RESOLUTION_LIMIT, 1017);
    const settings = { ...DEFAULT_SETTINGS, paperSize: "Custom", customWidthMicrometres: 300000,
        customHeightMicrometres: 300000, resolutionLimit: 1017 };
    const geometry = calculatePageGeometry(settings);
    for (const height of [9999, 10000, 10001]) {
        const placement = calculatePlacement(geometry, { width: 10000, height });
        assert.equal(placement.rasterBudgetLimited, height > 10000 ? true : undefined);
        assert.ok(placement.widthPixels * placement.heightPixels <= 100_000_000);
        if (height <= 10000) { assert.deepEqual([placement.widthPixels, placement.heightPixels], [10000, height]); }
        assert.ok(Math.abs(placement.widthPoints / placement.heightPoints - 10000 / height) < 1e-12);
    }
    const a3 = calculatePageGeometry({ ...settings, paperSize: "A3" });
    const panorama = calculatePlacement(a3, { width: 16000, height: 4000 });
    assert.equal(panorama.rasterBudgetLimited, undefined);
    assert.ok(panorama.widthPixels * panorama.heightPixels < 36_000_000);
});

test("fit, crop, actual size and auto orientation use upright axes", () => {
    const settings = { ...DEFAULT_SETTINGS, orientation: "Auto" };
    const source = { width: 160, height: 80 };
    const paper = calculatePageGeometry(settings, source);
    const square = calculatePageGeometry(settings, { width: 50, height: 50 });
    assert.deepEqual([paper.widthPoints, paper.heightPoints, square.widthPoints, square.heightPoints], [841.8898, 595.2756, 595.2756, 841.8898]);
    const small = calculatePlacement(paper, source, { fitMode: "fit-no-enlargement" });
    assert.deepEqual([small.widthPoints, small.heightPoints], [160, 80]);
    const actual = calculatePlacement(paper, source, { fitMode: "actual-size", physicalPpi: 600 });
    assert.deepEqual([actual.widthPoints, actual.heightPoints, actual.widthPixels, actual.heightPixels], [19.2, 9.6, 80, 40]);
    assert.throws(() => calculatePlacement(paper, { width: 1000, height: 800 }, { fitMode: "actual-size", physicalPpi: 72 }),
        ({ issues }) => issues[0].code === "actual-size-oversized");
    const fill = calculatePlacement(paper, source, { fitMode: "fill-crop" });
    assert.deepEqual(fill.crop, { left: 23, top: 0, width: 113, height: 80 });
    assert.deepEqual([fill.widthPoints, fill.heightPoints], [841.8898, 595.2756]);
});
