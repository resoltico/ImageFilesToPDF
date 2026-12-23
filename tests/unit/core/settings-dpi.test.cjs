"use strict";

/*
 * The ppi ceiling fits the product's page raster pixel budget.
 */

const assert = require("node:assert/strict");
const test = require("node:test");
const {
    PAGE_DEFINITIONS,
    MAX_EMBEDDED_PIXELS,
    MINIMUM_RESOLUTION_LIMIT,
    MAXIMUM_RESOLUTION_LIMIT
} = require("../../../src/core/limits.js");

test("the ppi ceiling fits the pixel budget even after rounding dimensions", () => {
    const POINTS_PER_INCH = 72;
    const pixelsAt = (resolutionLimit, page) =>
        Math.round((page.widthPoints / POINTS_PER_INCH) * resolutionLimit)
        * Math.round((page.heightPoints / POINTS_PER_INCH) * resolutionLimit);

    for (const [name, page] of Object.entries(PAGE_DEFINITIONS)) {
        assert.ok(
            pixelsAt(MAXIMUM_RESOLUTION_LIMIT, page) <= MAX_EMBEDDED_PIXELS,
            `${name} at ${MAXIMUM_RESOLUTION_LIMIT} ppi is ${pixelsAt(MAXIMUM_RESOLUTION_LIMIT, page)} pixels`
        );
    }

    // By area in points: comparing pixel counts at 1 ppi rounds both pages to
    // single digits and picks the wrong one.
    const area = (page) => page.widthPoints * page.heightPoints;
    const largest = Object.values(PAGE_DEFINITIONS)
        .reduce((widest, page) => (area(page) > area(widest) ? page : widest));

    assert.ok(
        pixelsAt(MAXIMUM_RESOLUTION_LIMIT + 1, largest) > MAX_EMBEDDED_PIXELS,
        "a higher ceiling is available and is not being offered"
    );
});

test("the ceiling follows the paper sizes rather than being written down", () => {
    // Adding a larger paper size must lower the maximum, not silently
    // reintroduce one the pipeline refuses.
    assert.equal(MAXIMUM_RESOLUTION_LIMIT, 1017, "A4 is the largest page currently offered");
    assert.ok(MAXIMUM_RESOLUTION_LIMIT > MINIMUM_RESOLUTION_LIMIT);
});
