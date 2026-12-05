"use strict";
const { setupToolProblem, setupFailure } = require("../core/setup.js");
const { buildVipsProbeArgv, buildVipsheaderProbeArgv, isVipsheaderUsable, isVipsVersionUsable,
    buildPdfcpuProbeArgv, isPdfcpuUsable } = require("./preflight.js");

const { TOOL_NAMES } = require("../core/executable-search.js");
const SETUP_BUDGET = { timeoutMs: 15000 };

function accepted(result, check) {
    return result.status === 0 && !result.error && check(result.stdout);
}

async function checkedTool(ports, name, found, capability) {
    if (!found.file) { return setupToolProblem(found.override ? "override-invalid" : "tool-missing", name, found.override); }
    function problem(result) {
        const issue = setupToolProblem("tool-unusable", name, found.override);
        return { ...issue, diagnostic: { tool: name, path: found.file, status: result.status, message: result.error || result.stderr || result.stdout } };
    }
    if (name === "pdfcpu") {
        const version = await ports.run(buildPdfcpuProbeArgv(found.file), SETUP_BUDGET);
        return accepted(version, isPdfcpuUsable) ? null : problem(version);
    }
    const version = await ports.run([found.file, "--version"], SETUP_BUDGET);
    if (!accepted(version, isVipsVersionUsable)) { return problem(version); }
    if (capability === "inspection") { return null; }
    return ports.withSample(async (sample) => {
        const header = name === "vipsheader";
        const argv = header ? buildVipsheaderProbeArgv(found.file, sample.input) : buildVipsProbeArgv(found.file, sample);
        const result = await ports.run(argv, SETUP_BUDGET);
        if (name === "vips" && result.settlement === "uncertain") { sample.retain?.(); }
        return accepted(result, header ? isVipsheaderUsable : sample.outputExists) ? null : problem(result);
    });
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
