"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");
const { HEADER, ICC_DICTIONARY, SRGB, GRAY_DICTIONARY, GRAY_SRGB, imageDictionary, pageContent } = require("../../../src/engine/pdf-profile.js");

test("only the declared PDF 1.7 writer profile has the current producer signature", () => {
    assert.equal(HEADER, "%PDF-1.7\n%\xE2\xE3\xCF\xD3\n%ImageFilesToPDF:2\n");
});

test("page fill uses the published RGB profile and rounds near-zero coordinates canonically", () => {
    const geometry = { widthPoints: 595.2756, heightPoints: 841.8898, background: { red: 255, green: 128, blue: 0 } };
    const placement = { widthPoints: 595.2756, heightPoints: 4.0494938776, leftPoints: -0.000000000001, bottomPoints: 418.9201530612 };
    assert.equal(pageContent(geometry, placement), [
        "q", "/PageRGB cs", "1 0.5019607843 0 scn", "0 0 595.2756 841.8898 re f", "Q", "q",
        "595.2756 0 0 4.0494938776 0 418.9201530612 cm", "/Image Do", "Q", ""
    ].join("\n"));
    assert.equal(SRGB.readUInt32BE(0), SRGB.length);
    assert.equal(SRGB.toString("ascii", 16, 20), "RGB ");
    assert.equal(SRGB.toString("ascii", 36, 40), "acsp");
    assert.equal(ICC_DICTIONARY, "<< /N 3 /Alternate /DeviceRGB /Length 456 >>");
});

test("the D50 grayscale profile is an ICC profile with the matching PDF alternate", () => {
    assert.equal(GRAY_SRGB.readUInt32BE(0), 364);
    assert.equal(GRAY_SRGB.length, 364);
    assert.equal(GRAY_SRGB.toString("ascii", 16, 20), "GRAY");
    assert.equal(GRAY_SRGB.toString("ascii", 36, 40), "acsp");
    assert.equal(GRAY_DICTIONARY, "<< /N 1 /Alternate /DeviceGray /Length 364 >>");
});

test("image dictionaries declare only the qualified RGB profile and repeat Flate row facts", () => {
    const image = { width: 5, height: 6, filter: "FlateDecode", depth: 16, channels: 3 };
    const tagged = imageDictionary({ ...image, srgb: true }, 14);
    assert.equal(tagged, "<< /Type /XObject /Subtype /Image /Width 5 /Height 6 /ColorSpace [/ICCBased 3 0 R] /BitsPerComponent 16 /Filter /FlateDecode /DecodeParms << /Predictor 15 /Colors 3 /BitsPerComponent 16 /Columns 5 >> /Length 14 0 R >>");
    assert.equal(imageDictionary({ ...image, channels: 1, srgb: true }, 14),
        "<< /Type /XObject /Subtype /Image /Width 5 /Height 6 /ColorSpace /DeviceGray /BitsPerComponent 16 /Filter /FlateDecode /DecodeParms << /Predictor 15 /Colors 1 /BitsPerComponent 16 /Columns 5 >> /Length 14 0 R >>");
    assert.match(imageDictionary({ ...image, channels: 1, graySrgb: true }, 14), /\/ColorSpace \[\/ICCBased 4 0 R\]/u);
    assert.match(imageDictionary({ ...image, srgb: true, graySrgb: true }, 14), /\/ColorSpace \[\/ICCBased 3 0 R\]/u);
    assert.equal(imageDictionary({ ...image, filter: "DCTDecode", depth: 8 }, 14),
        "<< /Type /XObject /Subtype /Image /Width 5 /Height 6 /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length 14 0 R >>");
});
