"use strict";

/* Classify standard JPEG metadata markers without reading or reporting values. */
/* eslint-disable no-magic-numbers -- JPEG segment markers and offsets. */
const EXIF = "Exif\0\0";
const XMP = ["http://ns.adobe.com/xap/1.0/\0", "http://ns.adobe.com/xmp/extension/\0"];

function jpegMetadataKind(reader, marker, offset, length) {
    if (marker === 0xfe) { return "comment"; }
    if (marker !== 0xe1) { return null; }
    const prefix = String.fromCharCode(...reader.read(offset + 4, Math.min(length - 2, XMP[1].length)));
    if (prefix.startsWith(EXIF)) { return "exif"; }
    return XMP.some((tag) => prefix.startsWith(tag)) ? "xmp" : null;
}
/* eslint-enable no-magic-numbers */

module.exports = { jpegMetadataKind };
