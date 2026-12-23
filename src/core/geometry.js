"use strict";
const { rgbOf } = require("./color.js");
const { POINTS_PER_INCH, PAGE_DEFINITIONS } = require("./limits.js");

const SIDES_PER_AXIS = 2;
const PERCENT_BASE = 100;

function calculatePageGeometry(settings) {
    const definition = PAGE_DEFINITIONS[settings.paperSize];
    const portrait = settings.orientation !== "Landscape";
    const insetPoints = Math.min(definition.widthPoints, definition.heightPoints) * Number(settings.marginPercent) / PERCENT_BASE;
    return { widthPoints: portrait ? definition.widthPoints : definition.heightPoints,
        heightPoints: portrait ? definition.heightPoints : definition.widthPoints, resolutionLimit: settings.resolutionLimit,
        insetPoints, background: rgbOf(settings.background) };
}

/** Fit the entire image to the page and cap embedded samples independently. */
function calculatePlacement(geometry, source) {
    const totalInset = geometry.insetPoints * SIDES_PER_AXIS;
    const scale = Math.min((geometry.widthPoints - totalInset) / source.width, (geometry.heightPoints - totalInset) / source.height);
    const widthPoints = source.width * scale;
    const heightPoints = source.height * scale;
    return { widthPoints, heightPoints,
        leftPoints: (geometry.widthPoints - widthPoints) / SIDES_PER_AXIS,
        bottomPoints: (geometry.heightPoints - heightPoints) / SIDES_PER_AXIS,
        // A nonempty rectangle requires at least one sample even on a subpixel axis.
        widthPixels: Math.max(1, Math.min(source.width, Math.floor(widthPoints / POINTS_PER_INCH * geometry.resolutionLimit))),
        heightPixels: Math.max(1, Math.min(source.height, Math.floor(heightPoints / POINTS_PER_INCH * geometry.resolutionLimit))) };
}

const RGB_BANDS = 3;

function canPassThrough(source, placement) {
    return source.format === "JPEG" && source.pdfJpeg === true && source.gainMap === false && source.bands === RGB_BANDS && !source.icc && source.orientation === 1 &&
        ["", "srgb"].includes(source.interpretation) && source.width <= placement.widthPixels && source.height <= placement.heightPixels;
}
module.exports = { calculatePlacement, calculatePageGeometry, canPassThrough };
