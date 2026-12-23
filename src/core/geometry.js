"use strict";
const { rgbOf } = require("./color.js");
const { POINTS_PER_INCH, PAGE_DEFINITIONS } = require("./limits.js");

const SIDES_PER_AXIS = 2;
const PERCENT_BASE = 100;
// Paper sizes use at most four decimal places, and integer percentages add two.
const UNITS_PER_POINT = 1000000;
const UNITS_PER_INCH = BigInt(UNITS_PER_POINT) * BigInt(POINTS_PER_INCH);

function calculatePageGeometry(settings) {
    const definition = PAGE_DEFINITIONS[settings.paperSize];
    const portrait = settings.orientation !== "Landscape";
    const insetPoints = Math.min(definition.widthPoints, definition.heightPoints) * Number(settings.marginPercent) / PERCENT_BASE;
    return { widthPoints: portrait ? definition.widthPoints : definition.heightPoints,
        heightPoints: portrait ? definition.heightPoints : definition.widthPoints, resolutionLimit: settings.resolutionLimit,
        insetPoints, background: rgbOf(settings.background) };
}

function sampleLimit(pixels, otherPixels, ownBudget, otherBudget) {
    // Either edge can constrain the scale. Integer division keeps exact thresholds intact.
    const ownLimit = Number(ownBudget / UNITS_PER_INCH);
    const otherLimit = Number(otherBudget * pixels / (UNITS_PER_INCH * otherPixels));
    // A nonempty rectangle requires at least one sample even on a subpixel axis.
    return Math.max(1, Math.min(Number(pixels), ownLimit, otherLimit));
}

/** Fit the entire image inside the margin and cap embedded samples independently. */
function calculatePlacement(geometry, source) {
    const totalInset = geometry.insetPoints * SIDES_PER_AXIS;
    const innerWidth = geometry.widthPoints - totalInset;
    const innerHeight = geometry.heightPoints - totalInset;
    const sourceWidth = BigInt(source.width);
    const sourceHeight = BigInt(source.height);
    const resolution = BigInt(geometry.resolutionLimit);
    const widthBudget = BigInt(Math.round(innerWidth * UNITS_PER_POINT)) * resolution;
    const heightBudget = BigInt(Math.round(innerHeight * UNITS_PER_POINT)) * resolution;
    const scale = Math.min(innerWidth / source.width, innerHeight / source.height);
    const widthPoints = source.width * scale;
    const heightPoints = source.height * scale;
    return { widthPoints, heightPoints,
        leftPoints: (geometry.widthPoints - widthPoints) / SIDES_PER_AXIS,
        bottomPoints: (geometry.heightPoints - heightPoints) / SIDES_PER_AXIS,
        widthPixels: sampleLimit(sourceWidth, sourceHeight, widthBudget, heightBudget),
        heightPixels: sampleLimit(sourceHeight, sourceWidth, heightBudget, widthBudget) };
}

const RGB_BANDS = 3;

function canPassThrough(source, placement) {
    return source.format === "JPEG" && source.pdfJpeg === true && source.gainMap === false && source.bands === RGB_BANDS && !source.icc && source.orientation === 1 &&
        ["", "srgb"].includes(source.interpretation) && source.width <= placement.widthPixels && source.height <= placement.heightPixels;
}
module.exports = { calculatePlacement, calculatePageGeometry, canPassThrough };
