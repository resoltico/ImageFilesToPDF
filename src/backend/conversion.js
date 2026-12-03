"use strict";
const { message } = require("../core/messages.js");
const { imageInspection } = require("./image-inspection.js");
const { buildThumbnailArgv, buildFlattenArgv, buildDecodeArgv, hasAlphaBand } = require("./commands.js");
const { buildPdfcpuImportArgv, buildPdfcpuInfoArgv, readPageCountFrom,
    buildPdfcpuValidateArgv, buildPdfcpuMergeArgv } = require("./pdfcpu.js");
const { mergeGroups } = require("./merging.js");

async function normalizeImage(operations, tools, { captured, source, page, settings, remove }) {
    const { path, placement } = page;
    const intermediate = path.endsWith(".png") && hasAlphaBand(source.bands, source.interpretation);
    const prepared = `${path}.v`;
    const { toolPath } = operations;
    try {
        await operations.run(buildThumbnailArgv(tools.vips, toolPath(captured.path), toolPath(intermediate ? prepared : path),
            { placement, source, intermediate, background: settings.background, quality: settings.quality }), message("operationNormalizingImage"));
        if (intermediate) {
            await operations.run(buildFlattenArgv(tools.vips, toolPath(prepared), toolPath(path), settings.background), message("operationFlattening"));
        }
        operations.verifyFile(path, message("artifactPreparedImage"));
    } finally { if (intermediate) { remove(prepared); } }
}

function conversionOperations(operations, tools) {
    const { toolPath } = operations;
    const importArgs = (path, pages, settings) => buildPdfcpuImportArgv(tools.pdfcpu, toolPath(path), pages.map(toolPath), settings);
    return {
        ...imageInspection(operations, tools),
        checkDecode: (path) => operations.run(buildDecodeArgv(tools.vips, toolPath(path)), message("operationCheckingImageData"), { readOnly: true }),
        prepareImage: (input) => normalizeImage(operations, tools, input),
        pagesFit: (...inputs) => operations.fits(importArgs(...inputs)),
        async importPages(path, pages, settings) {
            await operations.run(importArgs(path, pages, settings), message("operationCreatingPages"));
            operations.verifyFile(path, message("artifactPdfPages"));
        },
        mergeGroups: (output, paths) => mergeGroups(tools.pdfcpu, output, paths, operations),
        async merge(output, inputs) {
            await operations.run(buildPdfcpuMergeArgv(tools.pdfcpu, toolPath(output), inputs.map(toolPath)), message("operationAssemblingPdf"));
            operations.verifyFile(output, message("artifactAssembledPdf"));
        },
        async pageCount(path) {
            return readPageCountFrom(await operations.run(buildPdfcpuInfoArgv(tools.pdfcpu, toolPath(path)), message("operationCountingPages"), { readOnly: true }));
        },
        validate: (path) => operations.run(buildPdfcpuValidateArgv(tools.pdfcpu, toolPath(path)), message("operationValidatingPdf"), { readOnly: true })
    };
}
module.exports = { conversionOperations };
