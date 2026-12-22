"use strict";
const { setupToolProblem, setupFailure, ICC_COLOR_MANAGEMENT } = require("../core/setup.js");
const { message } = require("../core/messages.js");
const { buildVipsProbeArgv, buildVipsheaderProbeArgv, isVipsheaderUsable,
    buildPdfcpuProbeArgv, versionProblem } = require("./preflight.js");

const { TOOL_NAMES } = require("../core/executable-search.js");
const SETUP_BUDGET = { timeoutMs: 15000 };

function failedProbe(result) {
    if (result.cause === "timeout") { return { cause: "timed-out" }; }
    if (result.started === false) {
        const code = result.launchDiagnostic?.code;
        return { cause: "not-started", ...(result.launchProblem ? { launchProblem: result.launchProblem } : {}),
            ...(code ? { nativeCode: code } : {}) };
    }
    return result.status === 0 && !result.error && result.settlement !== "uncertain" ? null : { cause: "failed" };
}

function missingIcc(result) {
    return result.settlement === "settled" && Number.isInteger(result.status) && result.status !== 0 &&
        !result.error && !result.cause &&
        String(result.stderr).split(/\r?\n/u).includes('VipsOperation: class "icc_transform" not found');
}

async function checkedTool(ports, name, found) {
    if (!found.file) {
        return setupToolProblem(found.override ? "override-invalid" : "tool-missing", name, found.override,
            { cause: found.cause ?? "missing" });
    }
    function problem(result, failure) {
        const issue = setupToolProblem("tool-unusable", name, found.override, { ...failure, selectedPath: found.file });
        const loaderDetail = failure.launchProblem === "missing-dll" ? message("toolMissingDll", { name }) : "";
        return { ...issue, diagnostic: { tool: name, path: found.file, status: result.status, ...result.launchDiagnostic,
            message: result.error || result.stderr || result.stdout || loaderDetail } };
    }
    const pdfcpu = name === "pdfcpu";
    const version = await ports.run(pdfcpu ? buildPdfcpuProbeArgv(found.file) : [found.file, "--version"], SETUP_BUDGET);
    const versionFailure = failedProbe(version) ?? versionProblem(name, version.stdout);
    if (versionFailure) { return problem(version, versionFailure); }
    if (pdfcpu) { return null; }
    return ports.withSample(async (sample) => {
        const header = name === "vipsheader";
        const argv = header ? buildVipsheaderProbeArgv(found.file, sample.input) : buildVipsProbeArgv(found.file, sample);
        const result = await ports.run(argv, SETUP_BUDGET);
        if (name === "vips" && result.settlement === "uncertain") { sample.retain?.(); }
        const failure = !header && missingIcc(result)
            ? { cause: "failed", capability: ICC_COLOR_MANAGEMENT, selectedPath: found.file } : failedProbe(result);
        if (failure) { return problem(result, failure); }
        return (header ? isVipsheaderUsable(result.stdout) : await sample.thumbnailUsable())
            ? null : problem(result, { cause: "unrecognized-output" });
    });
}

async function checkRequiredTools(ports, capability) {
    ports.checkpoint();
    const names = capability === "inspection" ? ["vipsheader"] : TOOL_NAMES;
    const probes = await Promise.allSettled(names.map(async (name) => {
        const found = await ports.locate(name);
        const issue = await checkedTool(ports, name, found);
        return { name, file: found.file, issue };
    }));
    ports.checkpoint();
    const tools = {};
    const issues = [];
    for (const probe of probes) {
        if (probe.status === "rejected") { throw probe.reason; }
        const { name, file, issue } = probe.value;
        if (issue) { issues.push(issue); }
        else { tools[name] = file; }
    }
    if (issues.length > 0) { throw setupFailure(issues, ports.platform); }
    return tools;
}

module.exports = { checkRequiredTools };
