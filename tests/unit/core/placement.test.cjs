"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");
const {
    calculatePlacement,
    calculatePageGeometry
} = require("../../../src/core/geometry.js");

/*
 * Where an image sits on the page.
 *
 * Physical placement and sampling density are separate decisions. Deciding
 * placement from the pixel canvas made the resolution setting move the
 * picture: the same photograph covered 102 mm at 300 ppi and 51 mm at 600.
 */

function settings(overrides) {
    return {
        paperSize: "A4",
        orientation: "Portrait", marginPercent: "0",
        resolutionLimit: 300,
        quality: 92,
        mode: "combined", imageMetadata: "preserve",
        background: "#FFFFFF",
        ...overrides
    };
}

test("placement makes the whole image as large as the page allows", () => {
    const a4 = calculatePageGeometry(settings({ resolutionLimit: 300 }));

    // A small 3:4 portrait reaches both side edges and has equal top and bottom gaps.
    const small = calculatePlacement(a4, { width: 480, height: 640 });
    assert.equal(small.widthPoints.toFixed(4), "595.2756");
    assert.equal(small.heightPoints.toFixed(4), "793.7008");
    assert.equal(small.leftPoints.toFixed(4), "0.0000");
    assert.equal(small.bottomPoints.toFixed(4), "24.0945");

    // 1200x800 is wider than A4's 595 points: scaled down to the width.
    const wide = calculatePlacement(a4, { width: 1200, height: 800 });

    assert.equal(Math.round(wide.widthPoints), 595);
    assert.equal(Math.round(wide.heightPoints), 397);

    // 800x1200 is taller than A4's 842 points: scaled down to the height.
    const tall = calculatePlacement(a4, { width: 800, height: 1200 });

    assert.equal(Math.round(tall.heightPoints), 842);
    assert.ok(tall.widthPoints < 595);
});

test("an image with the paper's aspect ratio reaches all four edges", () => {
    const letter = calculatePageGeometry(settings({ paperSize: "Letter" }));
    const placement = calculatePlacement(letter, { width: 153, height: 198 });
    assert.deepEqual(placement, {
        widthPoints: 612, heightPoints: 792, leftPoints: 0, bottomPoints: 0,
        widthPixels: 153, heightPixels: 198
    });
});

test("a 5% margin fits the oriented image within an equal inset on every edge", () => {
    const cases = [
        ["A4", "Portrait", 480, 640, [535.74804, 714.33072, 29.76378, 63.77954]],
        ["A4", "Landscape", 640, 480, [714.33072, 535.74804, 63.77954, 29.76378]],
        ["A4", "Portrait", 322, 640, [393.626002, 782.36224, 100.824799, 29.76378]],
        ["Letter", "Portrait", 153, 198, [550.8, 712.8, 30.6, 39.6]],
        ["Letter", "Portrait", 153, 203, [550.8, 730.8, 30.6, 30.6]]
    ];
    for (const [paperSize, orientation, width, height, expected] of cases) {
        const page = calculatePageGeometry(settings({ paperSize, orientation, marginPercent: "5" }));
        const { widthPoints, heightPoints, leftPoints, bottomPoints, widthPixels, heightPixels } = calculatePlacement(page, { width, height });
        const actual = [widthPoints, heightPoints, leftPoints, bottomPoints];
        assert.ok(actual.every((value, index) => Math.abs(value - expected[index]) < 0.000001), actual.join(", "));
        assert.deepEqual([widthPixels, heightPixels], [width, height]);
    }
});

test("placement never depends on the resolution", () => {
    // The defect this replaced: the same photograph covered 102 mm at 300 ppi
    // and 51 mm at 600, because the page was a larger number of pixels while
    // the image stayed the same number.
    const source = { width: 1200, height: 800 };
    const points = [72, 150, 300, 600, 1017].map((resolutionLimit) => {
        const placement = calculatePlacement(
            calculatePageGeometry(settings({ resolutionLimit })),
            source
        );

        return `${Math.round(placement.widthPoints)}x${Math.round(placement.heightPoints)}`;
    });

    assert.equal(new Set(points).size, 1, points.join(" "));
});

test("enlarging the page rectangle keeps the original sample dimensions", () => {
    const source = { width: 300, height: 200 };
    const at72 = calculatePlacement(calculatePageGeometry(settings({ resolutionLimit: 72 })), source);
    const at144 = calculatePlacement(calculatePageGeometry(settings({ resolutionLimit: 144 })), source);

    assert.deepEqual([at72.widthPixels, at72.heightPixels], [300, 200]);
    assert.deepEqual([at144.widthPixels, at144.heightPixels], [300, 200]);
    assert.equal(at72.widthPoints, at144.widthPoints);
    assert.ok(at72.widthPoints > source.width);
});

test("sample limits include the exact density threshold and truncate fractional samples", () => {
    const inset = calculatePageGeometry(settings({ paperSize: "Letter", marginPercent: "5", resolutionLimit: 120 }));
    const exact = calculatePlacement(inset, { width: 918, height: 400 });
    assert.deepEqual([exact.widthPixels, exact.heightPixels], [918, 400]);

    const above = calculatePlacement(inset, { width: 919, height: 400 });
    assert.deepEqual([above.widthPixels, above.heightPixels], [918, 399]);

    const noInset = calculatePageGeometry(settings({ paperSize: "Letter", resolutionLimit: 74 }));
    const exactWithoutInset = calculatePlacement(noInset, { width: 629, height: 99 });
    assert.deepEqual([exactWithoutInset.widthPixels, exactWithoutInset.heightPixels], [629, 99]);
});

test("a placement is never smaller than a pixel", () => {
    // A very small image at a very low resolution rounds towards nothing, and
    // vips cannot make an image of zero width.
    const placement = calculatePlacement(
        calculatePageGeometry(settings({ resolutionLimit: 72 })),
        { width: 1, height: 1 }
    );

    assert.ok(placement.widthPixels >= 1);
    assert.ok(placement.heightPixels >= 1);
});

test("orientation changes which edge constrains the placement", () => {
    const source = { width: 1200, height: 800 };
    const portrait = calculatePlacement(
        calculatePageGeometry(settings({ orientation: "Portrait", marginPercent: "0", resolutionLimit: 300 })),
        source
    );
    const landscape = calculatePlacement(
        calculatePageGeometry(settings({ orientation: "Landscape", marginPercent: "0", resolutionLimit: 300 })),
        source
    );

    assert.ok(
        landscape.widthPoints > portrait.widthPoints,
        "a wide image fits larger on a landscape page"
    );
});
