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
    const actual = calculatePlacement(paper, source, { ...settings, fitMode: "actual-size", physicalPpi: 600 });
    assert.deepEqual([actual.widthPoints, actual.heightPoints, actual.widthPixels, actual.heightPixels], [19.2, 9.6, 80, 40]);
    assert.throws(() => calculatePlacement(paper, { width: 1000, height: 800 }, { ...settings, fitMode: "actual-size", physicalPpi: 72 }),
        ({ issues }) => issues[0].code === "actual-size-oversized");
    const fill = calculatePlacement(paper, source, { fitMode: "fill-crop" });
    assert.deepEqual(fill.crop, { left: 23, top: 0, width: 113, height: 80 });
    assert.deepEqual([fill.widthPoints, fill.heightPoints], [841.8898, 595.2756]);
});

test("actual size accepts exact custom fits and rejects genuinely smaller printable extents", () => {
    for (const { edge, marginPercent, physicalPpi, source, orientation, axis } of [
        { edge: 25250, marginPercent: "5", physicalPpi: 1016, source: { width: 909, height: 100 }, orientation: "Portrait", axis: "leftPoints" },
        { edge: 26035, marginPercent: "0", physicalPpi: 360, source: { width: 400, height: 369 }, orientation: "Auto", axis: "bottomPoints" }
    ]) {
        const settings = { ...DEFAULT_SETTINGS, paperSize: "Custom", customHeightMicrometres: 35000, orientation,
            marginPercent, physicalPpi, fitMode: "actual-size", resolutionLimit: 1017 };
        const place = (difference) => {
            const page = { ...settings, customWidthMicrometres: edge + difference };
            return calculatePlacement(calculatePageGeometry(page, source), source, page);
        };
        assert.throws(() => place(-1), ({ issues }) => issues[0].code === "actual-size-oversized");
        const exact = place(0);
        assert.equal(exact[axis], marginPercent === "0" ? 0 : 25250 / 25400 * 72 * 0.05);
        assert.deepEqual([exact.widthPixels, exact.heightPixels], [source.width, source.height]);
        assert.ok(place(1)[axis] > exact[axis]);
    }
    const settings = { ...DEFAULT_SETTINGS, paperSize: "Letter", physicalPpi: 72, fitMode: "actual-size" };
    const page = calculatePageGeometry(settings);
    assert.deepEqual(calculatePlacement(page, { width: 612, height: 792 }, settings),
        { widthPoints: 612, heightPoints: 792, leftPoints: 0, bottomPoints: 0, widthPixels: 612, heightPixels: 792 });
});

test("Auto without a source previews portrait point geometry", () => {
    const geometry = calculatePageGeometry({ ...DEFAULT_SETTINGS, orientation: "Auto" });
    assert.deepEqual([geometry.widthPoints, geometry.heightPoints], [595.2756, 841.8898]);
});

test("a capped rectangular raster loses samples on both axes at the same scale", () => {
    const settings = { ...DEFAULT_SETTINGS, paperSize: "Custom", customWidthMicrometres: 1000000,
        customHeightMicrometres: 1000000, resolutionLimit: 1017 };
    const geometry = calculatePageGeometry(settings);
    const placement = calculatePlacement(geometry, { width: 15000, height: 10000 });
    assert.deepEqual([placement.widthPixels, placement.heightPixels, placement.rasterBudgetLimited], [12247, 8164, true]);
    assert.equal(placement.leftPoints, 0);
    assert.ok(Math.abs(placement.bottomPoints - 1000000 / 25400 * 72 / 6) < 1e-12);
    const exact = calculatePlacement(geometry, { width: 3300, height: 33792 });
    assert.deepEqual([exact.widthPixels, exact.heightPixels, exact.rasterBudgetLimited], [3125, 32000, true]);
});

test("fill centers a vertical crop and samples each rounded crop axis independently", () => {
    const settings = { ...DEFAULT_SETTINGS, paperSize: "Letter", resolutionLimit: 72, fitMode: "fill-crop" };
    const geometry = calculatePageGeometry(settings);
    const cropped = calculatePlacement(geometry, { width: 651, height: 1200 }, settings);
    assert.deepEqual(cropped, { widthPoints: 612, heightPoints: 792, leftPoints: 0, bottomPoints: 0,
        widthPixels: 612, heightPixels: 792, crop: { left: 0, top: 179, width: 651, height: 842 } });
    const thin = calculatePlacement(geometry, { width: 1, height: 1200 }, settings);
    assert.deepEqual(thin.crop, { left: 0, top: 599, width: 1, height: 1 });
    assert.deepEqual([thin.widthPixels, thin.heightPixels], [1, 1]);
});

test("custom paper samples use the exact printable edge without changing point placement", () => {
    const source = { width: 2000, height: 2000 };
    for (const [edge, resolutionLimit] of [[77451, 661], [30000, 127], [27411, 661]]) {
        for (const offset of [-1, 0, 1]) {
            const side = edge + offset;
            // With 5% on each side, the printable edge in inches is side × 9 / 254000.
            const expectedSamples = Number(BigInt(side) * 9n * BigInt(resolutionLimit) / 254000n);
            const printablePoints = side * 9 * 72 / 254000;
            const insetPoints = side * 72 / 508000;
            for (const fitMode of ["fill-crop", "fit"]) {
                const settings = { ...DEFAULT_SETTINGS, paperSize: "Custom",
                    customWidthMicrometres: side, customHeightMicrometres: side, marginPercent: "5", resolutionLimit, fitMode };
                const placement = calculatePlacement(calculatePageGeometry(settings, source), source, settings);
                assert.deepEqual([placement.widthPixels, placement.heightPixels], [expectedSamples, expectedSamples],
                    `${fitMode}, ${side} µm at ${resolutionLimit} ppi`);
                assert.ok(Math.abs(placement.widthPoints - printablePoints) < 1e-12);
                assert.ok(Math.abs(placement.heightPoints - printablePoints) < 1e-12);
                assert.ok(Math.abs(placement.leftPoints - insetPoints) < 1e-12);
                assert.ok(Math.abs(placement.bottomPoints - insetPoints) < 1e-12);
            }
        }
    }
});

test("Actual Size preserves point geometry when its raster ceiling rounds an axis below one sample", () => {
    const settings = { ...DEFAULT_SETTINGS, paperSize: "Letter", resolutionLimit: 72, physicalPpi: 144, fitMode: "actual-size" };
    const geometry = calculatePageGeometry(settings);
    assert.deepEqual(calculatePlacement(geometry, { width: 1, height: 100 }, settings), {
        widthPoints: 0.5, heightPoints: 50, leftPoints: 305.75, bottomPoints: 371, widthPixels: 1, heightPixels: 50
    });
    for (const source of [{ width: 1225, height: 1 }, { width: 1, height: 1585 }]) {
        assert.throws(() => calculatePlacement(geometry, source, settings), ({ issues }) =>
            issues[0].code === "actual-size-oversized" && issues[0].stage === "planning" &&
            issues[0].messageId === "actualSizeDoesNotFit");
    }
});

test("preset Actual Size centers against the defined point edges", () => {
    const settings = { ...DEFAULT_SETTINGS, resolutionLimit: 72, physicalPpi: 72, fitMode: "actual-size" };
    const page = calculatePageGeometry(settings);
    assert.deepEqual(calculatePlacement(page, { width: 100, height: 100 }, settings), {
        widthPoints: 100, heightPoints: 100, leftPoints: 247.6378, bottomPoints: 370.9449, widthPixels: 100, heightPixels: 100
    });
});

test("Fit centers an enlargement inside both printable edges and retains preset precision for the raster", () => {
    const settings = { ...DEFAULT_SETTINGS, paperSize: "Letter", marginPercent: "5", resolutionLimit: 72 };
    const geometry = calculatePageGeometry(settings);
    const tall = calculatePlacement(geometry, { width: 300, height: 1200 });
    assert.deepEqual([tall.widthPoints, tall.heightPoints, tall.leftPoints, tall.widthPixels, tall.heightPixels],
        [182.7, 730.8, 214.65, 182, 730]);
    assert.ok(Math.abs(tall.bottomPoints - 30.6) < 1e-12);
    const small = calculatePlacement(geometry, { width: 100, height: 200 });
    assert.deepEqual([small.widthPoints, small.heightPoints, small.widthPixels, small.heightPixels], [365.4, 730.8, 100, 200]);
    const wide = calculatePlacement(geometry, { width: 300, height: 150 });
    assert.deepEqual([wide.widthPoints, wide.heightPoints, wide.bottomPoints], [550.8, 275.4, 258.3]);
    assert.ok(Math.abs(wide.leftPoints - 30.6) < 1e-12);
    const a4 = calculatePageGeometry({ ...DEFAULT_SETTINGS, resolutionLimit: 183 });
    const sampled = calculatePlacement(a4, { width: 3000, height: 1500 });
    assert.deepEqual([sampled.widthPixels, sampled.heightPixels], [1512, 756]);
});
