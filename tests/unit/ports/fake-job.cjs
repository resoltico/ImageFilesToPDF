"use strict";

/*
 * The job the page and PDF tests run against: A4 portrait at 72 ppi, with
 * the tools in fixed places so a command can be compared literally.
 */

const { calculatePageGeometry } = require("../../../src/core/geometry.js");
const { inspectCaptures, verifiedCapture } = require("../../../src/application/source-inspection.js");
const { beginPagePreparation } = require("../../../src/application/pages.js");
const { checkRequiredTools } = require("../../../src/backend/tool-check.js");
const { conversionOperations } = require("../../../src/backend/conversion.js");
const { createJob: createApplicationJob, runJob: runApplicationJob } = require("../../../src/application/job.js");
const { documentPlan } = require("../../../src/core/document-plan.js");
const { runOutcome } = require("../../../src/core/outcomes.js");
const { createProgress } = require("../../../src/application/progress.js");


const geometry = () => calculatePageGeometry({
    paperSize: "A4",
    orientation: "Portrait", marginPercent: "0",
    resolutionLimit: 72,
    quality: 85,
    mode: "combined",
    background: "#FFFFFF"
});

const tools = { vips: "/v/vips", vipsheader: "/v/vipsheader", pdfcpu: "/v/pdfcpu" };

function makeJob(app) {
    return {
        operations: app.operations,
        geometry: geometry(),
        settings: { quality: 85, background: "#FFFFFF" },
        timestamp: "20260904_010203",
        workspace: "/tmp/ImageFilesToPDF.X",
        artifacts: new Map(),
        cleanupIssues: [],
        storage: app.storage,
        destinationNames: app.destinationNames,
        progress: createProgress([]),
        publication: app.publication,
        sources: app.sources,
        tools,
        conversion: conversionOperations(app.operations, tools)
    };
}

/*
 * What admission hands over: the path, the name to use for the output, and
 * the folder the PDF goes in -- which for a directly selected file is its own.
 */
function imageOf(path) {
    return {
        path,
        admission: { identity: path, version: "1", image: { loader: "pngload", format: "PNG", width: 600, height: 400,
            bands: 3, orientation: 1, pages: 1, icc: false, interpretation: "srgb", gainMap: false, sampleFormat: "uchar" } },
        originalName: path.slice(path.lastIndexOf("/") + 1),
        folder: path.slice(0, path.lastIndexOf("/") + 1)
    };
}

async function inspectCaptured(job, owned, original) {
    const [facts] = await inspectCaptures(job, [owned]);
    return verifiedCapture(owned, facts, original);
}

async function preparePage(job, source, index) {
    const work = beginPagePreparation(job, source, index);
    try {
        const captured = await work.ready;
        const [facts] = await inspectCaptures(job, [captured]);
        return await work.finish(await work.verify({ capture: captured, facts }));
    } finally { work.close(); }
}

async function createJob(operations, settings, timestamp, { tools: executables, ...environment }) {
    const job = await createApplicationJob(operations, settings, {
        ...environment, progress: createProgress([]), conversion: conversionOperations(operations, executables)
    }, []);
    return { ...job, timestamp };
}

async function runJob(job, sources) {
    const documents = [], issues = [];
    job.plans = documentPlan(job.settings, sources, job.timestamp, { separateName: job.operations.outputName })
        .map(({ sources: group, destination: path }) => ({ sources: group, target: { kind: "automatic", path } }));
    await runApplicationJob(job, { documents, issues });
    return runOutcome(documents, [], issues, job.progress.diagnostics);
}

module.exports = { makeJob, imageOf, preparePage, inspectCaptured, createJob, runJob, conversionOperations, checkRequiredTools };
