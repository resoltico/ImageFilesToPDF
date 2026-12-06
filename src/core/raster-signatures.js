"use strict";

const SIGNATURE_BYTES = 12;
const WEBP_TAG_OFFSET = 8;
const FILE_TYPE_OFFSET = 4;
const MAJOR_BRAND_OFFSET = 8;
/* eslint-disable no-magic-numbers -- The format specifications define these byte sequences. */
const PNG_SIGNATURE = Object.freeze([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const REQUIRED_SIGNATURES = [
    ["PNG", [[0, PNG_SIGNATURE]]],
    ["JPEG", [[0, [0xff, 0xd8, 0xff]]]],
    ["TIFF", [[0, [0x49, 0x49, 0x2a, 0x00]]]],
    ["TIFF", [[0, [0x4d, 0x4d, 0x00, 0x2a]]]],
    ["TIFF", [[0, [0x49, 0x49, 0x2b, 0x00]]]],
    ["TIFF", [[0, [0x4d, 0x4d, 0x00, 0x2b]]]],
    ["WebP", [[0, [0x52, 0x49, 0x46, 0x46]], [WEBP_TAG_OFFSET, [0x57, 0x45, 0x42, 0x50]]]]
];
const HEIF_BRANDS = ["heic", "heix", "hevc", "hevx", "heim", "heis", "hevm", "hevs", "mif1", "msf1", "avif", "avis"];
const PDF_JPEG_FRAME_MARKERS = Object.freeze([0xc0, 0xc1, 0xc2]);
const JPEG_FRAME_FIELDS = 6;
const JPEG_SEGMENT_LENGTH_FIELD = 2;

function isJpegFrame(tag) {
    return tag >= 0xc0 && tag <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(tag);
}

function supportedJpegCoding(tag, depth) {
    return PDF_JPEG_FRAME_MARKERS.includes(tag) && depth === 8;
}

function pdfJpegFrameLength(tag, length) {
    return PDF_JPEG_FRAME_MARKERS.includes(tag) && length >= JPEG_FRAME_FIELDS + JPEG_SEGMENT_LENGTH_FIELD ? JPEG_FRAME_FIELDS : 0;
}

function pdfJpegFrame(bytes) {
    const [depth, , , , , channels] = bytes;
    if (depth !== 8 || ![1, 3].includes(channels)) { return null; }
    const fields = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    return { width: fields.getUint16(3), height: fields.getUint16(1), depth, channels };
}

/* eslint-enable no-magic-numbers */

function rasterFormat(prefix) {
    const recognized = REQUIRED_SIGNATURES.find(([, signature]) => signature.every(([offset, bytes]) =>
        bytes.every((byte, index) => prefix[offset + index] === byte)));
    if (recognized) { return recognized[0]; }
    const type = String.fromCharCode(...prefix.slice(FILE_TYPE_OFFSET, MAJOR_BRAND_OFFSET));
    const brand = String.fromCharCode(...prefix.slice(MAJOR_BRAND_OFFSET, SIGNATURE_BYTES));
    return type === "ftyp" && HEIF_BRANDS.includes(brand) ? "HEIF" : null;
}

module.exports = { PNG_SIGNATURE, SIGNATURE_BYTES, pdfJpegFrameLength, pdfJpegFrame, rasterFormat, isJpegFrame, supportedJpegCoding };
