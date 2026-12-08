"use strict";
const { message } = require("./messages.js");

/* Paper dimensions are PostScript points. The conservative ppi ceiling keeps
 * a page-filling embedded image within pdfcpu's 100 megapixel default. */
const PAGE_DEFINITIONS = {
    A4: { label: "A4", widthPoints: 595.2756, heightPoints: 841.8898 },
    Letter: { label: message("settingLetter"), widthPoints: 612, heightPoints: 792 }
};

const JPEG_HEADER_RECORD_LIMIT = 4096;
const INSPECTION_BUDGETS = Object.freeze({
    "jpeg-header-budget": JPEG_HEADER_RECORD_LIMIT,
    "jpeg-scan-budget": 4096,
    "jpeg-fill-budget": 4096,
    "webp-chunk-budget": 4096,
    "heif-box-budget": 4096,
    "png-chunk-budget": 131072
});
const INSPECTION_BATCH_SIZE = 16;
const MINIMUM_RESOLUTION_LIMIT = 72;
const MAX_PDF_FILENAME_BYTES = 255;

const PDFCPU_PIXEL_LIMIT = 100000000;
const POINTS_PER_INCH = 72;

function squareInchesOf({ widthPoints, heightPoints }) {
    return (widthPoints / POINTS_PER_INCH) * (heightPoints / POINTS_PER_INCH);
}

function largestPageArea() {
    return Math.max(...Object.values(PAGE_DEFINITIONS).map(squareInchesOf));
}

const MAXIMUM_RESOLUTION_LIMIT = Math.floor(
    Math.sqrt(PDFCPU_PIXEL_LIMIT / largestPageArea())
);
const MAX_DECODED_SOURCE_BYTES = 1073741824;
const SAMPLE_BYTES = Object.freeze({ uchar: 1, char: 1, ushort: 2, short: 2,
    uint: 4, int: 4, float: 4, double: 8, complex: 8, dpcomplex: 16 });
const MAX_SAMPLE_BYTES = Math.max(...Object.values(SAMPLE_BYTES));

const RGB_BANDS = 3;
const GREY_ALPHA_BANDS = 2;

function decodedSourceBytes({ width, height, bands, sampleFormat, hdrPng }) {
    const source = bands * (Object.hasOwn(SAMPLE_BYTES, sampleFormat) ? SAMPLE_BYTES[sampleFormat] : MAX_SAMPLE_BYTES);
    // HDR color transforms promote grayscale to RGB and keep alpha at float precision.
    const working = hdrPng === undefined ? source : Math.max(bands, RGB_BANDS + Number(bands === GREY_ALPHA_BANDS)) * SAMPLE_BYTES.float;
    return width * height * Math.max(source, working);
}

const MINIMUM_QUALITY = 1;
const MAXIMUM_QUALITY = 100;

module.exports = {
    PAGE_DEFINITIONS,
    JPEG_HEADER_RECORD_LIMIT,
    INSPECTION_BUDGETS,
    INSPECTION_BATCH_SIZE,
    MAX_PDF_FILENAME_BYTES,
    MAX_DECODED_SOURCE_BYTES,
    decodedSourceBytes,
    POINTS_PER_INCH,
    PDFCPU_PIXEL_LIMIT,
    MINIMUM_RESOLUTION_LIMIT,
    MAXIMUM_RESOLUTION_LIMIT,
    MINIMUM_QUALITY,
    MAXIMUM_QUALITY
};
