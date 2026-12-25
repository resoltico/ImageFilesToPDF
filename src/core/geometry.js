"use strict";
const { rgbOf } = require("./color.js");
const { POINTS_PER_INCH, MICROMETRES_PER_INCH, PAGE_DEFINITIONS, MAX_EMBEDDED_PIXELS } = require("./limits.js");
const { FIT_MODE, CUSTOM_PAPER } = require("./settings.js");
const { OperationError } = require("./errors.js");
const { issueMessage } = require("./messages.js");

const SIDES_PER_AXIS = 2;
const PERCENT_BASE = 100;
const PRESET_UNITS_PER_POINT = 10000;
// Preset edges have denominators dividing 10,000 and custom edges have denominator 3,175.
// Their least common denominator is 1,270,000; percent insets add a factor of 100.
const UNITS_PER_POINT = 127_000_000;
const UNITS_PER_INCH = BigInt(UNITS_PER_POINT) * BigInt(POINTS_PER_INCH);

function calculatePageGeometry(settings, source) {
    const definition = settings.paperSize === CUSTOM_PAPER ? {
        widthPoints: settings.customWidthMicrometres * POINTS_PER_INCH / MICROMETRES_PER_INCH,
        heightPoints: settings.customHeightMicrometres * POINTS_PER_INCH / MICROMETRES_PER_INCH
    } : PAGE_DEFINITIONS[settings.paperSize];
    const shorter = Math.min(definition.widthPoints, definition.heightPoints);
    const longer = Math.max(definition.widthPoints, definition.heightPoints);
    const landscape = settings.orientation === "Landscape" || settings.orientation === "Auto" && source?.width > source?.height;
    const insetPoints = shorter * Number(settings.marginPercent) / PERCENT_BASE;
    return { widthPoints: landscape ? longer : shorter,
        heightPoints: landscape ? shorter : longer, resolutionLimit: settings.resolutionLimit,
        insetPoints, background: rgbOf(settings.background) };
}

function sampleLimit(pixels, otherPixels, ownBudget, otherBudget) {
    // Either edge can constrain the scale. Integer division keeps exact thresholds intact.
    const ownLimit = Number(ownBudget / UNITS_PER_INCH);
    const otherLimit = Number(otherBudget * pixels / (UNITS_PER_INCH * otherPixels));
    // A nonempty rectangle requires at least one sample even on a subpixel axis.
    return Math.max(1, Math.min(Number(pixels), ownLimit, otherLimit));
}

function rasterBudget(width, height) {
    if (width * height <= MAX_EMBEDDED_PIXELS) { return { widthPixels: width, heightPixels: height }; }
    // At the supported paper and resolution limits, neither reduced edge is subpixel.
    // These are the two edges at the same scale, rounded down to keep the area bounded.
    return { widthPixels: Math.floor(Math.sqrt(MAX_EMBEDDED_PIXELS * width / height)),
        heightPixels: Math.floor(Math.sqrt(MAX_EMBEDDED_PIXELS * height / width)), rasterBudgetLimited: true };
}

function centeredCrop(source, width, height) {
    const retainedWidth = Math.max(1, Math.min(source.width, Math.round(source.height * width / height)));
    const retainedHeight = Math.max(1, Math.min(source.height, Math.round(source.width * height / width)));
    return { left: Math.floor((source.width - retainedWidth) / SIDES_PER_AXIS),
        top: Math.floor((source.height - retainedHeight) / SIDES_PER_AXIS), width: retainedWidth, height: retainedHeight };
}

function actualRectangle(geometry, source, settings) {
    const unitsPerInch = settings.paperSize === CUSTOM_PAPER ? MICROMETRES_PER_INCH : PRESET_UNITS_PER_POINT * POINTS_PER_INCH;
    const unitsPerPoint = unitsPerInch / POINTS_PER_INCH;
    // Recover the exact integer edges from their point representation after orientation.
    const width = Math.round(geometry.widthPoints * unitsPerPoint);
    const height = Math.round(geometry.heightPoints * unitsPerPoint);
    // Compare lengths in units of 1 / (paper units per inch × ppi × 100) inches.
    const paperFactor = BigInt(settings.physicalPpi) * BigInt(PERCENT_BASE);
    const imageFactor = BigInt(unitsPerInch) * BigInt(PERCENT_BASE);
    const inset = BigInt(Math.min(width, height)) * BigInt(settings.physicalPpi) * BigInt(settings.marginPercent);
    const horizontal = BigInt(width) * paperFactor - BigInt(source.width) * imageFactor;
    const vertical = BigInt(height) * paperFactor - BigInt(source.height) * imageFactor;
    const totalInset = BigInt(SIDES_PER_AXIS) * inset;
    if (horizontal < totalInset || vertical < totalInset) {
        const issue = issueMessage("actual-size-oversized", "planning", "actualSizeDoesNotFit");
        throw new OperationError(issue.message, { issues: [issue] });
    }
    const denominator = unitsPerInch * settings.physicalPpi * PERCENT_BASE * SIDES_PER_AXIS;
    return {
        widthPoints: source.width * POINTS_PER_INCH / settings.physicalPpi,
        heightPoints: source.height * POINTS_PER_INCH / settings.physicalPpi,
        leftPoints: Number(horizontal) * POINTS_PER_INCH / denominator,
        bottomPoints: Number(vertical) * POINTS_PER_INCH / denominator
    };
}

/** Choose a physical rectangle first; the native raster has its own limits. */
function calculatePlacement(geometry, source, settings = {}) {
    const totalInset = geometry.insetPoints * SIDES_PER_AXIS;
    const innerWidth = geometry.widthPoints - totalInset;
    const innerHeight = geometry.heightPoints - totalInset;
    const fit = Math.min(innerWidth / source.width, innerHeight / source.height);
    const fill = settings.fitMode === FIT_MODE.fill;
    const actual = settings.fitMode === FIT_MODE.actual;
    const crop = fill ? centeredCrop(source, innerWidth, innerHeight) : undefined;
    const uncroppedFit = settings.fitMode === FIT_MODE.noEnlargement ? Math.min(1, fit) : fit;
    const widthPoints = fill ? innerWidth : source.width * uncroppedFit;
    const heightPoints = fill ? innerHeight : source.height * uncroppedFit;
    const rectangle = actual ? actualRectangle(geometry, source, settings) : {
        widthPoints, heightPoints,
        leftPoints: (geometry.widthPoints - widthPoints) / SIDES_PER_AXIS,
        bottomPoints: (geometry.heightPoints - heightPoints) / SIDES_PER_AXIS
    };
    const sourceWidth = BigInt(crop?.width ?? source.width);
    const sourceHeight = BigInt(crop?.height ?? source.height);
    const resolution = BigInt(geometry.resolutionLimit);
    const widthBudget = BigInt(Math.round(innerWidth * UNITS_PER_POINT)) * resolution;
    const heightBudget = BigInt(Math.round(innerHeight * UNITS_PER_POINT)) * resolution;
    function samples(pixels, otherPixels, ownBudget, otherBudget) {
        // The smallest supported printable edge has room for at least one sample.
        if (fill) { return Math.min(Number(pixels), Number(ownBudget / UNITS_PER_INCH)); }
        if (actual) { return Math.max(1, Number(pixels * BigInt(Math.min(settings.physicalPpi, geometry.resolutionLimit)) / BigInt(settings.physicalPpi))); }
        return sampleLimit(pixels, otherPixels, ownBudget, otherBudget);
    }
    return { ...rectangle,
        ...rasterBudget(samples(sourceWidth, sourceHeight, widthBudget, heightBudget),
            samples(sourceHeight, sourceWidth, heightBudget, widthBudget)),
        ...(crop ? { crop } : {}) };
}

const RGB_BANDS = 3;

function canPassThrough(source, placement) {
    return !placement.crop && source.format === "JPEG" && source.pdfJpeg === true && source.gainMap === false && source.bands === RGB_BANDS && !source.icc && source.orientation === 1 &&
        source.interpretation === "srgb" && source.width <= placement.widthPixels && source.height <= placement.heightPixels;
}
module.exports = { calculatePlacement, calculatePageGeometry, canPassThrough };
