"use strict";

const INSPECTION_MESSAGES = Object.freeze({
    sourceUnexaminable: "This file could not be examined.",
    sourceChanged: "The source changed after selection; try again when it is stable.",
    sourceDamaged: "This image is damaged or incomplete.",
    sourceUnsupportedJpegCoding: "This JPEG uses an unsupported coding method. Convert it to an 8-bit Huffman JPEG or PNG and try again.",
    sourceMissingAfterSelection: "This file disappeared after selection.",
    sourceInspectionUnknown: "libvips could not read this file."
});

module.exports = { INSPECTION_MESSAGES };
