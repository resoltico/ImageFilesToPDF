"use strict";
const { rgbOf } = require("../core/color.js");
const { message } = require("../core/messages.js");
const { imageInspection } = require("./image-inspection.js");
const { buildThumbnailArgv, buildFlattenArgv, buildDecodeArgv, hasAlphaBand, SOURCE_VIPS_ENV, renderingBudget } = require("./commands.js");
const { buildPdfcpuInfoArgv, readPageCountFrom, buildPdfcpuValidateArgv } = require("./pdfcpu.js");

const { OperationError, diagnosticText, commandOf } = require("../core/errors.js");
const { decodingDamage } = require("./metadata.js");

const VIPS_ENV = { VIPS_CONCURRENCY: "2", VIPS_DISC_THRESHOLD: "32m", VIPS_BLOCK_UNTRUSTED: undefined };
const PDFCPU_BUDGET_MS = 120000;

function runVips(operations, argv, label, { sourceInput, ...options } = {}) {
    return operations.run(argv, label, { ...options, env: sourceInput ? { ...VIPS_ENV, ...SOURCE_VIPS_ENV } : VIPS_ENV });
}

async function decode(operations, argv, label, options) {
    try { return await runVips(operations, argv, label, options); }
    catch (error) {
        if (error instanceof OperationError && decodingDamage(diagnosticText(error))) {
            throw new OperationError(message("sourceDamaged"), { cause: error, evidence: "damaged-source",
                diagnostic: { ...error.diagnostic, message: diagnosticText(error) }, command: commandOf(error) });
        }
        throw error;
    }
}

const LOSSLESS_DEPTH = 16;

function neutralMatte(background) {
    const { red, green, blue } = rgbOf(background);
    return red === green && green === blue;
}

async function normalizeUshort(operations, vips, { captured, source, page, settings, remove, grayscale }) {
    const { toolPath } = operations;
    const timeoutMs = renderingBudget(source);
    const intermediates = [];
    const raster = { input: `${toolPath(captured.path)}[fail-on=warning]` };
    async function transform(operation, args, sourceInput) {
        const path = `${page.path}-${operation}.v`;
        intermediates.push(path);
        await decode(operations, [vips, operation, raster.input, toolPath(path), ...args], message("operationNormalizingImage"), { sourceInput, timeoutMs });
        Object.assign(raster, { input: toolPath(path) });
    }
    try {
        await transform("autorot", [], true);
        const alpha = hasAlphaBand(source.bands, source.interpretation);
        if (source.icc) {
            await transform("icc_transform", ["srgb", "--embedded", `--depth=${LOSSLESS_DEPTH}`]);
            if (grayscale) { await transform("colourspace", ["grey16"]); }
        } else if (alpha && source.interpretation === "grey16" && !grayscale) {
            await transform("colourspace", ["rgb16"]);
        }
        if (alpha) {
            const path = `${page.path}-flatten.v`;
            intermediates.push(path);
            await runVips(operations, buildFlattenArgv(vips, raster.input, toolPath(path), { background: settings.background, highPrecision: true, grayscale }),
                message("operationFlattening"), { timeoutMs });
            Object.assign(raster, { input: toolPath(path) });
        }
        const { widthPixels, heightPixels } = page.placement;
        const output = `${toolPath(page.path)}[keep=none,bitdepth=${LOSSLESS_DEPTH}]`;
        const command = widthPixels !== source.width || heightPixels !== source.height
            ? [vips, "resize", raster.input, output, String(widthPixels / source.width), `--vscale=${heightPixels / source.height}`]
            : [vips, "copy", raster.input, output];
        await runVips(operations, command, message("operationNormalizingImage"), { timeoutMs });
        operations.verifyFile(page.path, message("artifactPreparedImage"));
    } finally { for (const path of intermediates) { remove(path); } }
}

async function normalizeImage(operations, tools, { captured, source, page, settings, remove }) {
    const { path, placement } = page;
    const alpha = path.endsWith(".png") && hasAlphaBand(source.bands, source.interpretation);
    const grayscale = alpha && ["b-w", "grey16"].includes(source.interpretation) && neutralMatte(settings.background);
    if (path.endsWith(".png") && ["grey16", "rgb16"].includes(source.interpretation)) {
        await normalizeUshort(operations, tools.vips, { captured, source, page, settings, remove, grayscale });
        return;
    }
    const prepared = `${path}.v`;
    const { toolPath } = operations;
    const timeoutMs = renderingBudget(source);
    const restoreGray = grayscale && source.icc;
    const matteInput = restoreGray ? `${path}-gray.v` : prepared;
    try {
        await decode(operations, buildThumbnailArgv(tools.vips, toolPath(captured.path), toolPath(alpha ? prepared : path),
            { placement, source, intermediate: alpha, grayscale, background: settings.background, quality: settings.quality }), message("operationNormalizingImage"),
        { sourceInput: true, timeoutMs });
        if (restoreGray) {
            await runVips(operations, [tools.vips, "colourspace", toolPath(prepared), toolPath(matteInput), "b-w"],
                message("operationNormalizingImage"), { timeoutMs });
        }
        if (alpha) {
            await runVips(operations, buildFlattenArgv(tools.vips, toolPath(matteInput), toolPath(path), { ...settings, grayscale }),
                message("operationFlattening"), { timeoutMs });
        }
        operations.verifyFile(path, message("artifactPreparedImage"));
    } finally {
        if (alpha) { remove(prepared); }
        if (restoreGray) { remove(matteInput); }
    }
}

function conversionOperations(operations, tools) {
    const { toolPath } = operations;
    return {
        ...imageInspection(operations, tools),
        checkDecode: (path, source) => decode(operations, buildDecodeArgv(tools.vips, toolPath(path)), message("operationCheckingImageData"),
            { readOnly: true, sourceInput: true, timeoutMs: renderingBudget(source) }),
        prepareImage: (input) => normalizeImage(operations, tools, input),
        async pageCount(path) {
            return readPageCountFrom(await operations.run(buildPdfcpuInfoArgv(tools.pdfcpu, toolPath(path)), message("operationCountingPages"),
                { readOnly: true, timeoutMs: PDFCPU_BUDGET_MS }));
        },
        validate: (path) => operations.run(buildPdfcpuValidateArgv(tools.pdfcpu, toolPath(path)), message("operationValidatingPdf"),
            { readOnly: true, timeoutMs: PDFCPU_BUDGET_MS })
    };
}
module.exports = { conversionOperations };
