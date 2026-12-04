"use strict";
const { rgbOf } = require("../core/color.js");
const DAMAGE_THRESHOLD = "warning";
const FAIL_ON_DAMAGE = `--fail-on=${DAMAGE_THRESHOLD}`;
const GRAY_ALPHA_BANDS = 2;
const RGB_ALPHA_BANDS = 4;

function backgroundVector(background, scale = 1) {
    const { red, green, blue } = rgbOf(background);
    return [red, green, blue].map((channel) => channel * scale).join(" ");
}

function hasAlphaBand(bandCount, interpretation) {
    const bands = Number(bandCount);
    return bands === GRAY_ALPHA_BANDS || (interpretation === "cmyk" ? bands > RGB_ALPHA_BANDS : bands >= RGB_ALPHA_BANDS);
}

function buildThumbnailArgv(vipsPath, inputPath, outputPath, options) {
    const { placement, source, background, quality, intermediate } = options;
    const saver = intermediate ? outputPath : `${outputPath}[keep=none${outputPath.endsWith(".jpg") ? `,Q=${quality},background=${backgroundVector(background)}` : ""}]`;
    const argv = [vipsPath, "thumbnail", inputPath, saver, String(placement.widthPixels), `--height=${placement.heightPixels}`, "--size=down", FAIL_ON_DAMAGE];
    if (source.bands !== 1 || source.icc) { argv.push("--export-profile=srgb"); }
    return argv;
}

const USHORT_MATTE_SCALE = 257;
const USHORT_ALPHA_MAX = 65535;

function buildFlattenArgv(vipsPath, inputPath, outputPath, { background, highPrecision = false }) {
    return [vipsPath, "flatten", inputPath, outputPath.endsWith(".png") ? `${outputPath}[keep=none]` : outputPath,
        `--background=${backgroundVector(background, highPrecision ? USHORT_MATTE_SCALE : 1)}`,
        ...(highPrecision ? [`--max-alpha=${USHORT_ALPHA_MAX}`] : [])];
}
function buildDecodeArgv(vipsPath, inputPath) { return [vipsPath, "avg", `${inputPath}[fail-on=${DAMAGE_THRESHOLD}]`]; }
module.exports = { FAIL_ON_DAMAGE, buildThumbnailArgv, buildFlattenArgv, buildDecodeArgv, hasAlphaBand };
