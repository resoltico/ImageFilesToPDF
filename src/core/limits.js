"use strict";
const { message } = require("./messages.js");

/* Paper dimensions are PostScript points. */
const PAGE_DEFINITIONS = {
    A4: { label: "A4", widthPoints: 595.2756, heightPoints: 841.8898 },
    Letter: { label: message("settingLetter"), widthPoints: 612, heightPoints: 792 },
    A3: { label: "A3", widthPoints: 841.8898, heightPoints: 1190.5512 },
    A5: { label: "A5", widthPoints: 419.5276, heightPoints: 595.2756 },
    Legal: { label: message("settingLegal"), widthPoints: 612, heightPoints: 1008 }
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
const MAX_FILENAME_UNITS = 255;

// Bound the page raster's work and expanded size: 100 MP needs up to
// 600 MB of RGB16 samples before encoding, even if the encoded file is small.
const MAX_EMBEDDED_PIXELS = 100_000_000;
const POINTS_PER_INCH = 72;
const MICROMETRES_PER_INCH = 25_400;
const MINIMUM_CUSTOM_EDGE = 25_000;
const MAXIMUM_CUSTOM_EDGE = 1_000_000;
const MAXIMUM_RESOLUTION_LIMIT = 1017;
const MAX_DECODED_SOURCE_BYTES = 1073741824;
const SAMPLE_BYTES = Object.freeze({ uchar: 1, ushort: 2, float: 4 });

const RGB_BANDS = 3;
const GREY_ALPHA_BANDS = 2;

function decodedSourceBytes({ width, height, bands, sampleFormat }, linearColor = false) {
    const source = bands * SAMPLE_BYTES[sampleFormat];
    // cICP transforms promote grayscale to RGB and keep alpha at float precision.
    const working = linearColor ? Math.max(bands, RGB_BANDS + Number(bands === GREY_ALPHA_BANDS)) * SAMPLE_BYTES.float : source;
    return width * height * Math.max(source, working);
}

const MINIMUM_QUALITY = 1;
const MAXIMUM_QUALITY = 100;

module.exports = {
    PAGE_DEFINITIONS,
    JPEG_HEADER_RECORD_LIMIT,
    INSPECTION_BUDGETS,
    INSPECTION_BATCH_SIZE,
    MAX_FILENAME_UNITS,
    MAX_DECODED_SOURCE_BYTES,
    decodedSourceBytes,
    POINTS_PER_INCH,
    MICROMETRES_PER_INCH,
    MINIMUM_CUSTOM_EDGE,
    MAXIMUM_CUSTOM_EDGE,
    MAX_EMBEDDED_PIXELS,
    MINIMUM_RESOLUTION_LIMIT,
    MAXIMUM_RESOLUTION_LIMIT,
    MINIMUM_QUALITY,
    MAXIMUM_QUALITY
};
