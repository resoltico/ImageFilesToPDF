"use strict";
const { rgbOf } = require("../core/color.js");
const { message } = require("../core/messages.js");
const { hdrPngValues } = require("../core/png-count.js");
const { sourceIssue } = require("../core/source-policy.js");
const { imageInspection } = require("./image-inspection.js");
const { buildFieldsArgv } = require("./headers.js");
const { buildThumbnailArgv, buildFlattenArgv, buildDecodeArgv, hasAlphaBand, SOURCE_VIPS_ENV, renderingBudget } = require("./commands.js");
const { buildPdfcpuInfoArgv, readPageCountFrom, buildPdfcpuValidateArgv, checkPdfcpu } = require("./pdfcpu.js");

const { OperationError, diagnosticText, commandOf } = require("../core/errors.js");
const { decodingDamage, fieldAbsent, scalarValues, missingDecoder } = require("./metadata.js");

const VIPS_ENV = { VIPS_CONCURRENCY: "2", VIPS_DISC_THRESHOLD: "32m", VIPS_BLOCK_UNTRUSTED: undefined };
const PDFCPU_BUDGET_MS = 120000;

function runVips(operations, argv, label, { sourceInput, ...options } = {}) {
    return operations.run(argv, label, { ...options, env: sourceInput ? { ...VIPS_ENV, ...SOURCE_VIPS_ENV } : VIPS_ENV });
}

async function decode(operations, argv, label, options) {
    try { return await runVips(operations, argv, label, options); }
    catch (error) {
        if (!(error instanceof OperationError)) { throw error; }
        const detail = diagnosticText(error);
        const codec = missingDecoder(detail);
        if (codec) {
            const diagnostic = { ...error.diagnostic, message: detail };
            const issue = sourceIssue("decoder-missing", { codec, platform: operations.platform }, diagnostic);
            throw new OperationError(issue.message, { cause: error, diagnostic, issues: [{ ...issue, stage: "preparation" }] });
        }
        if (decodingDamage(detail)) {
            throw new OperationError(message("sourceDamaged"), { cause: error, evidence: "damaged-source",
                diagnostic: { ...error.diagnostic, message: detail }, command: commandOf(error) });
        }
        throw error;
    }
}

const LOSSLESS_DEPTH = 16;
const SDR_DEPTH = 8;
const CICP_FIELDS = ["cicp-colour-primaries", "cicp-transfer-characteristics", "cicp-matrix-coefficients", "cicp-full-range-flag"];

function neutralMatte(background) {
    const { red, green, blue } = rgbOf(background);
    return red === green && green === blue;
}

function requiredHdrPngValues(hdrPng) {
    if (hdrPng === undefined) { return null; }
    const values = hdrPngValues(hdrPng);
    if (!values) { throw new OperationError(message("hdrPngEncodingUnsupported")); }
    return values;
}

async function confirmHdrPng(operations, header, raster, { expected, timeoutMs }) {
    const label = message("operationNormalizingImage");
    const argv = buildFieldsArgv(header, CICP_FIELDS, [raster]);
    const response = await runVips(operations, argv, label, { readOnly: true, timeoutMs }).catch((error) => {
        if (!(error instanceof OperationError) || !CICP_FIELDS.some((field) => fieldAbsent(diagnosticText(error), field))) { throw error; }
        throw new OperationError(message("hdrPngDecoderUnavailable"), { cause: error });
    });
    const values = scalarValues(response, expected.length);
    if (!expected.every((value, index) => String(value) === values[index])) {
        throw new OperationError(message("hdrPngDecoderUnavailable"));
    }
}

async function normalizePngColor(source, { grayscale, alpha, hdr, depth, transform, confirmColor }) {
    if (hdr) {
        // CICP2scRGB's 16-bit path expects RGB16. Preserve gray samples and alpha during promotion.
        if (source.interpretation === "grey16") { await transform("colourspace", ["rgb16"], { name: "rgb16" }); }
        await confirmColor();
        await transform("CICP2scRGB", []);
        await transform("scRGB2CICP", ["--colour-primaries=bt709", "--transfer-characteristics=srgb", `--depth=${depth}`]);
        if (grayscale) { await transform("colourspace", [depth === LOSSLESS_DEPTH ? "grey16" : "b-w"]); }
    } else if (source.icc) {
        await transform("icc_transform", ["srgb", "--embedded", `--depth=${depth}`]);
        if (grayscale) { await transform("colourspace", ["grey16"]); }
    } else if (alpha && source.interpretation === "grey16" && !grayscale) {
        await transform("colourspace", ["rgb16"]);
    }
}

async function normalizePng(operations, tools, { captured, source, page, settings, remove, grayscale, highPrecision }) {
    const { vips, vipsheader } = tools;
    const { toolPath } = operations;
    const timeoutMs = renderingBudget(source);
    const depth = highPrecision ? LOSSLESS_DEPTH : SDR_DEPTH;
    const hdr = requiredHdrPngValues(source.hdrPng);
    const intermediates = [];
    const raster = { input: `${toolPath(captured.path)}[fail-on=warning]` };
    async function transform(operation, args, { sourceInput, name = operation } = {}) {
        const path = `${page.path}-${name}.v`;
        intermediates.push(path);
        await decode(operations, [vips, operation, raster.input, toolPath(path), ...args], message("operationNormalizingImage"), { sourceInput, timeoutMs });
        Object.assign(raster, { input: toolPath(path) });
    }
    try {
        await transform("autorot", [], { sourceInput: true });
        const alpha = hasAlphaBand(source.bands, source.interpretation);
        await normalizePngColor(source, { grayscale, alpha, hdr, depth, transform,
            confirmColor: () => confirmHdrPng(operations, vipsheader, raster.input, { expected: hdr, timeoutMs }) });
        if (alpha) {
            const path = `${page.path}-flatten.v`;
            intermediates.push(path);
            await runVips(operations, buildFlattenArgv(vips, raster.input, toolPath(path), { background: settings.background, highPrecision, grayscale }),
                message("operationFlattening"), { timeoutMs });
            Object.assign(raster, { input: toolPath(path) });
        }
        const { widthPixels, heightPixels } = page.placement;
        const output = `${toolPath(page.path)}[keep=none,bitdepth=${depth}]`;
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
    const graySource = ["b-w", "grey16"].includes(source.interpretation);
    const grayscale = alpha && graySource && neutralMatte(settings.background);
    const highPrecision = ["grey16", "rgb16"].includes(source.interpretation);
    if (path.endsWith(".png") && (highPrecision || source.hdrPng !== undefined)) {
        await normalizePng(operations, tools, { captured, source, page, settings, remove, highPrecision,
            grayscale: grayscale || source.hdrPng !== undefined && graySource && !alpha });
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
            return readPageCountFrom(await checkPdfcpu(operations, buildPdfcpuInfoArgv(tools.pdfcpu, toolPath(path)),
                message("operationCountingPages"), PDFCPU_BUDGET_MS));
        },
        validate: (path) => checkPdfcpu(operations, buildPdfcpuValidateArgv(tools.pdfcpu, toolPath(path)),
            message("operationValidatingPdf"), PDFCPU_BUDGET_MS)
    };
}
module.exports = { conversionOperations };
