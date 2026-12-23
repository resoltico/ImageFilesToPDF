"use strict";

const { Buffer } = require("node:buffer");

// Compact ICC Profiles sRGB-v2-micro, CC0-1.0, Git blob f4d01f3bd05c2fa08e55a0d3783fe938ea0edfca.
// https://github.com/saucecontrol/Compact-ICC-Profiles/blob/master/profiles/sRGB-v2-micro.icc
const SRGB = Buffer.from(
    "AAAByGxjbXMCEAAAbW50clJHQiBYWVogB+IAAwAUAAkADgAdYWNzcE1TRlQAAAAAc2F3c2N0cmwAAAAAAAAAAAAAAAAAAPbWAAEAAAAA0y1oYW5knZEAPUCAsD1AdCyBnqUijgAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAJZGVzYwAAAPAAAABfY3BydAAAAQwAAAAMd3RwdAAAARgAAAAUclhZWgAAASwAAAAUZ1hZWgAAAUAAAAAUYlhZWgAAAVQAAAAUclRSQwAAAWgAAABgZ1RSQwAAAWgAAABgYlRSQwAAAWgAAABgZGVzYwAAAAAAAAAFdVJHQgAAAAAAAAAAAAAAAHRleHQAAAAAQ0MwAFhZWiAAAAAAAADzVAABAAAAARbJWFlaIAAAAAAAAG+gAAA48gAAA49YWVogAAAAAAAAYpYAALeJAAAY2lhZWiAAAAAAAAAkoAAAD4UAALbEY3VydgAAAAAAAAAqAAAAfAD4AZwCdQODBMkGTggSChgMYg70Ec8U9hhqHC4gQySsKWoufjPrObM/1kZXTTZUdlwXZB1shnVWfo2ILJI2nKunjLLbvpnKx9dl5Hfx+f//",
    "base64");
const HEADER = "%PDF-1.7\n%\xE2\xE3\xCF\xD3\n%ImageFilesToPDF:1\n";
const CATALOG = 1;
const PAGE_TREE = 2;
const PROFILE = 3;
const FIRST_PAGE = 4;
const OBJECTS_PER_PAGE = 4;
const XREF_ENTRY_BYTES = 11;
const XREF_GENERATION_OFFSET = 9;
const XREF_FREE_GENERATION = 65535;
const XREF_ENTRIES_PER_BLOCK = 512;
const RGB_MAX = 255;
const DECIMAL_PLACES = 10;

function point(value) {
    const rounded = value.toFixed(DECIMAL_PLACES).replace(/\.?0+$/u, "");
    return rounded === "-0" ? "0" : rounded;
}
function ref(id) { return `${id} 0 R`; }
function paperOf({ widthPoints, heightPoints }) { return [widthPoints, heightPoints].map(point).join(" "); }

function pageContent(geometry, placement) {
    const { red, green, blue } = geometry.background;
    const rgb = [red, green, blue].map((channel) => point(channel / RGB_MAX)).join(" ");
    const image = [placement.widthPoints, 0, 0, placement.heightPoints, placement.leftPoints, placement.bottomPoints].map(point).join(" ");
    return `q\n/PageRGB cs\n${rgb} scn\n0 0 ${paperOf(geometry)} re f\nQ\nq\n${image} cm\n/Image Do\nQ\n`;
}

function imageDictionary({ width, height, depth, channels, filter, srgb }, length) {
    let colorSpace = channels === 1 ? "/DeviceGray" : "/DeviceRGB";
    if (channels !== 1 && srgb) { colorSpace = `[/ICCBased ${ref(PROFILE)}]`; }
    const decode = filter === "FlateDecode"
        ? ` /DecodeParms << /Predictor 15 /Colors ${channels} /BitsPerComponent ${depth} /Columns ${width} >>` : "";
    return `<< /Type /XObject /Subtype /Image /Width ${width} /Height ${height} /ColorSpace ${colorSpace} /BitsPerComponent ${depth} /Filter /${filter}${decode} /Length ${ref(length)} >>`;
}

const ICC_DICTIONARY = `<< /N 3 /Alternate /DeviceRGB /Length ${SRGB.length} >>`;

module.exports = { HEADER, CATALOG, PAGE_TREE, PROFILE, FIRST_PAGE, OBJECTS_PER_PAGE, XREF_ENTRY_BYTES, XREF_GENERATION_OFFSET,
    XREF_FREE_GENERATION, XREF_ENTRIES_PER_BLOCK, SRGB, ICC_DICTIONARY, ref, paperOf, pageContent, imageDictionary };
