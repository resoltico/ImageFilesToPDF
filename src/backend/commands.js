"use strict";
const { rgbOf } = require("../core/color.js");
const DAMAGE_THRESHOLD = "warning";
const FAIL_ON_DAMAGE = `--fail-on=${DAMAGE_THRESHOLD}`;
const SOURCE_VIPS_ENV = { VIPS_BLOCK_UNTRUSTED: "1", VIPS_UNLIMITED: undefined };
const RENDER_BASE_MS = 30000;
const RENDER_MS_PER_MEGAPIXEL = 250;
const PIXELS_PER_MEGAPIXEL = 1000000;

function renderingBudget({ width = 0, height = 0 } = {}) {
    return RENDER_BASE_MS + Math.ceil(width * height / PIXELS_PER_MEGAPIXEL) * RENDER_MS_PER_MEGAPIXEL;
}
function backgroundVector(background, scale = 1, grayscale = false) {
    const { red, green, blue } = rgbOf(background);
    return (grayscale ? [red] : [red, green, blue]).map((channel) => channel * scale).join(" ");
}

function buildThumbnailArgv(vipsPath, inputPath, outputPath, options) {
    const { placement, encoding, background, quality, intermediate, convertToSrgb } = options;
    const saver = intermediate ? outputPath : `${outputPath}[keep=none${encoding === "jpeg" ? `,Q=${quality},background=${backgroundVector(background)}` : ""}]`;
    const argv = [vipsPath, "thumbnail", inputPath, saver, String(placement.widthPixels), `--height=${placement.heightPixels}`, "--size=down", FAIL_ON_DAMAGE];
    if (convertToSrgb) { argv.push("--output-profile=srgb"); }
    return argv;
}

const USHORT_MATTE_SCALE = 257;
const USHORT_ALPHA_MAX = 65535;

function buildFlattenArgv(vipsPath, inputPath, outputPath, { background, highPrecision = false, grayscale = false, intermediate = false }) {
    return [vipsPath, "flatten", inputPath, intermediate ? outputPath : `${outputPath}[keep=none]`,
        `--background=${backgroundVector(background, highPrecision ? USHORT_MATTE_SCALE : 1, grayscale)}`,
        ...(highPrecision ? [`--max-alpha=${USHORT_ALPHA_MAX}`] : [])];
}
function buildDecodeArgv(vipsPath, inputPath) { return [vipsPath, "avg", `${inputPath}[fail-on=${DAMAGE_THRESHOLD}]`]; }
module.exports = { FAIL_ON_DAMAGE, SOURCE_VIPS_ENV, renderingBudget, buildThumbnailArgv, buildFlattenArgv, buildDecodeArgv };
