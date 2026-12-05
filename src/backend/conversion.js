"use strict";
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

async function normalizeUshort(operations, vips, { captured, source, page, settings, remove }) {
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
        } else if (alpha && source.interpretation === "grey16") {
            await transform("colourspace", ["rgb16"]);
        }
        if (alpha) {
            const path = `${page.path}-flatten.v`;
            intermediates.push(path);
            await runVips(operations, buildFlattenArgv(vips, raster.input, toolPath(path), { background: settings.background, highPrecision: true }),
                message("operationFlattening"), { timeoutMs });
            Object.assign(raster, { input: toolPath(path) });
        }
        const { widthPixels, heightPixels } = page.placement;
        const output = `${toolPath(page.path)}[keep=none,bitdepth=${LOSSLESS_DEPTH}]`;
        const resize = widthPixels !== source.width || heightPixels !== source.height;
        const command = resize
            ? [vips, "resize", raster.input, output, String(widthPixels / source.width), `--vscale=${heightPixels / source.height}`]
            : [vips, "copy", raster.input, output];
        await runVips(operations, command, message("operationNormalizingImage"), { timeoutMs });
        operations.verifyFile(page.path, message("artifactPreparedImage"));
    } finally { for (const path of intermediates) { remove(path); } }
}

async function normalizeImage(operations, tools, { captured, source, page, settings, remove }) {
    const { path, placement } = page;
    if (path.endsWith(".png") && ["grey16", "rgb16"].includes(source.interpretation)) {
        await normalizeUshort(operations, tools.vips, { captured, source, page, settings, remove });
        return;
    }
    const intermediate = path.endsWith(".png") && hasAlphaBand(source.bands, source.interpretation);
    const prepared = `${path}.v`;
    const { toolPath } = operations;
    const timeoutMs = renderingBudget(source);
    try {
        await decode(operations, buildThumbnailArgv(tools.vips, toolPath(captured.path), toolPath(intermediate ? prepared : path),
            { placement, source, intermediate, background: settings.background, quality: settings.quality }), message("operationNormalizingImage"),
        { sourceInput: true, timeoutMs });
        if (intermediate) {
            await runVips(operations, buildFlattenArgv(tools.vips, toolPath(prepared), toolPath(path), settings), message("operationFlattening"), { timeoutMs });
        }
        operations.verifyFile(path, message("artifactPreparedImage"));
    } finally { if (intermediate) { remove(prepared); } }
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
