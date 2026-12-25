"use strict";

const INSPECTION_MESSAGES = Object.freeze({
    sourceUnexaminable: "This file could not be examined. Check that it is accessible and try again.",
    sourceChanged: "The source changed after selection. Try again when it is stable.",
    sourceDamaged: "This image is damaged or incomplete. Export a fresh copy as PNG or JPEG and try again.",
    sourceUnsupportedJpegCoding: "This JPEG uses an unsupported coding method. Convert it to an 8-bit Huffman JPEG or PNG and try again.",
    sourceUnsupportedLayout: "This image uses an unsupported channel or sample layout. Export it as RGB or grayscale PNG and try again.",
    sourceUnsupportedPngColor: "This PNG uses unsupported cICP color signaling. Export it as an sRGB PNG and try again.",
    sourceMissingAfterSelection: "This file disappeared after selection. Select it again and retry.",
    sourceInspectionUnknown: "This file could not be read as an image. Export it as PNG or JPEG and try again."
});

module.exports = { INSPECTION_MESSAGES };
