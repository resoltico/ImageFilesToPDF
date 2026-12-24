import { createRequire } from "node:module";
import path from "node:path";
import { root } from "./repository.mjs";

export function guardedBundle(source, minimumNode, base = root, identity = "source") {
    const require = createRequire(path.join(base, "tools/node-boot.mjs"));
    const { issueMessage, messageTemplate, renderTemplate } = require("../src/core/messages.js");
    const { runOutcome } = require("../src/core/outcomes.js");
    const { supportsNode } = require("../src/core/runtime.js");
    const { exitCode } = require("../src/cli/exit-code.js");
    const { resultText, displayPath } = require("../src/cli/receipt.js");
    const { DOCTOR_VERSION } = require("../src/cli/schemas.js");
    const { INSTALL_GUIDES, INSTALL_OVERVIEW } = require("../src/core/installation-guide.js");
    const issue = issueMessage("runtime-unsupported", "setup", "runtimeUnsupported", { minimum: minimumNode });
    const outcome = runOutcome([], [], [issue]);
    const results = Object.fromEntries(["plan", "convert"].map((operation) => [operation, JSON.parse(resultText(operation, outcome, displayPath))]));
    const doctor = { schemaVersion: DOCTOR_VERSION, healthy: false, checks: [{ id: "node", status: "failed" }] };
    return `"use strict";
const MINIMUM_NODE_VERSION = ${JSON.stringify(minimumNode)};
${supportsNode.toString()}
if (!supportsNode(process.versions.node)) {
    const { writeSync } = require("node:fs");
    ${renderTemplate.toString()}
    const operation = process.argv[3] === "plan" ? "plan" : "convert";
    const result = ${JSON.stringify(results)}[operation];
    result.provenance.node = process.versions.node;
    result.provenance.build = ${JSON.stringify(identity)};
    const issue = result.issues[0];
    issue.params.found = process.versions.node;
    const guide = ${JSON.stringify(INSTALL_GUIDES)}[process.platform] ?? ${JSON.stringify(INSTALL_OVERVIEW)};
    issue.message = renderTemplate(${JSON.stringify(messageTemplate("runtimeUnsupported"))}, { ...issue.params, guide });
    process.exitCode = ${exitCode(outcome)};
    try {
        if (process.argv[2] === "doctor") {
            process.exitCode = 1;
            if (process.argv.slice(3).includes("--json")) {
                const diagnostic = ${JSON.stringify(doctor)};
                diagnostic.scope = process.argv.slice(3).includes("--plan") ? "inspection" : "conversion";
                Object.assign(diagnostic.checks[0], { version: process.versions.node, remedy: issue.message });
                writeSync(1, JSON.stringify(diagnostic) + "\\n");
            } else { writeSync(2, issue.message + "\\n"); }
        } else if (process.argv[2] === "machine") {
            writeSync(1, JSON.stringify(result) + "\\n");
        } else { writeSync(2, issue.message + "\\n"); }
    } catch { process.exitCode = 1; }
} else {
    const boot = Function("require", "module", "exports", "__filename", "__dirname", ${JSON.stringify(source)});
    boot(require, module, exports, __filename, __dirname);
}
`;
}
