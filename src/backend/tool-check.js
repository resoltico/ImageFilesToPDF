"use strict";
const { setupToolProblem, setupFailure } = require("../core/setup.js");
const { buildVipsProbeArgv, buildVipsheaderProbeArgv, isVipsheaderUsable, buildPdfcpuProbeArgv, isPdfcpuUsable } = require("./preflight.js");

const { TOOL_NAMES } = require("../core/executable-search.js");

function probeArgv(name, file, sample) {
    if (name === "pdfcpu") { return buildPdfcpuProbeArgv(file); }
    if (name === "vipsheader") { return buildVipsheaderProbeArgv(file, sample.input); }
    return buildVipsProbeArgv(file, sample);
}

function probeAccepted(name, result, sample) {
    if (result.status !== 0 || result.error) { return false; }
    if (name === "pdfcpu") { return isPdfcpuUsable(result.stdout); }
    if (name === "vipsheader") { return isVipsheaderUsable(result.stdout); }
    return sample.outputExists();
}

function checkedTool(ports, name, found, capability) {
    if (!found.file) { return setupToolProblem(found.override ? "override-invalid" : "tool-missing", name, found.override); }
    const inspect = async (sample) => {
        const advisory = capability === "inspection";
        const result = await ports.run(advisory ? [found.file, "--version"] : probeArgv(name, found.file, sample));
        if (name === "vips" && result.settlement === "uncertain") { sample.retain?.(); }
        // The banner identifies the installation. Patch suffixes need not be numeric.
        if (advisory ? result.status === 0 && !result.error && /^vips-\d+\.\d+\.\d/u.test(result.stdout) : probeAccepted(name, result, sample)) { return null; }
        const issue = setupToolProblem("tool-unusable", name, found.override);
        return { ...issue, diagnostic: { tool: name, path: found.file, status: result.status, message: result.error || result.stderr || result.stdout } };
    };
    return name === "pdfcpu" || capability === "inspection" ? inspect(null) : ports.withSample(inspect);
}

async function checkRequiredTools(ports, capability) {
    ports.checkpoint();
    const names = capability === "inspection" ? ["vipsheader"] : TOOL_NAMES;
    const probes = await Promise.allSettled(names.map(async (name) => {
        const found = await ports.locate(name);
        const issue = await checkedTool(ports, name, found, capability);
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
