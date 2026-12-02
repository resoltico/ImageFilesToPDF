import errors from "../src/core/messages.js";
import outcomes from "../src/core/outcomes.js";
import product from "../src/core/product.js";
import runtime from "../src/core/runtime.js";
import status from "../src/cli/exit-code.js";
import receipt from "../src/cli/receipt.js";
import installation from "../src/core/installation-guide.js";

const { issueMessage, messageTemplate, renderTemplate } = errors;
const { runOutcome } = outcomes;
const { MINIMUM_NODE_VERSION } = product;
const { supportsNode } = runtime;
const { exitCode } = status;
const { resultEnvelope } = receipt;
const { INSTALL_GUIDES, INSTALL_OVERVIEW } = installation;

export function guardedBundle(source) {
    const issue = issueMessage("runtime-unsupported", "setup", "runtimeUnsupported", { minimum: MINIMUM_NODE_VERSION });
    const outcome = runOutcome([], [], [issue]);
    const results = Object.fromEntries(["plan", "convert"].map((operation) => [operation, resultEnvelope(operation, outcome)]));
    return `"use strict";
const MINIMUM_NODE_VERSION = ${JSON.stringify(MINIMUM_NODE_VERSION)};
${supportsNode.toString()}
if (!supportsNode(process.versions.node)) {
    const { writeSync } = require("node:fs");
    ${renderTemplate.toString()}
    const operation = process.argv[3] === "plan" ? "plan" : "convert";
    const result = ${JSON.stringify(results)}[operation];
    const issue = result.issues[0];
    issue.params.found = process.versions.node;
    const guide = ${JSON.stringify(INSTALL_GUIDES)}[process.platform] ?? ${JSON.stringify(INSTALL_OVERVIEW)};
    issue.message = renderTemplate(${JSON.stringify(messageTemplate("runtimeUnsupported"))}, { ...issue.params, guide });
    process.exitCode = ${exitCode(outcome)};
    try {
        if (process.argv[2] === "machine") {
            writeSync(1, JSON.stringify(result) + "\\n");
        } else { writeSync(2, issue.message + "\\n"); }
    } catch { process.exitCode = 1; }
} else {
    const boot = Function("require", "module", "exports", "__filename", "__dirname", ${JSON.stringify(source)});
    boot(require, module, exports, __filename, __dirname);
}
`;
}
