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
        orientation: "Portrait",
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
        calculatePageGeometry(settings({ orientation: "Portrait", resolutionLimit: 300 })),
        source
    );
    const landscape = calculatePlacement(
        calculatePageGeometry(settings({ orientation: "Landscape", resolutionLimit: 300 })),
        source
    );

    assert.ok(
        landscape.widthPoints > portrait.widthPoints,
        "a wide image fits larger on a landscape page"
    );
});
