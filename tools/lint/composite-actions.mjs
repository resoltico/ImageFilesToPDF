import { execFileSync } from "node:child_process";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { parse, stringify } from "yaml";
import { root } from "../repository.mjs";
import { walk } from "./discovery.mjs";
import { assertActionPins, assertCleanDependencyRestores, hasActionlint } from "./workflow-rules.mjs";

const metadata = new Set(["action.yml", "action.yaml"]);

function compositeSteps(file, action) {
    if (action?.runs?.using !== "composite") { return null; }
    const { steps } = action.runs;
    if (!Array.isArray(steps) || steps.length === 0 || !steps.every((step) => step && typeof step === "object")) {
        throw new Error(`${file}: a composite action must have steps.`);
    }
    return steps;
}

function lintCompositeSteps(base, file, action, steps) {
    // actionlint reads workflows. Present the actual composite steps as a job
    // and declare the action's string inputs in the workflow call context.
    const inputs = Object.fromEntries(Object.keys(action.inputs ?? {}).map((name) => [name, { type: "string" }]));
    const workflow = stringify({
        on: { "workflow_call": { inputs } },
        jobs: { composite: { "runs-on": "ubuntu-24.04", steps } }
    });
    try {
        execFileSync("actionlint", ["-stdin-filename", file, "-"], { cwd: base, input: workflow, encoding: "utf8" });
    } catch (error) {
        throw new Error(`${file}: composite action validation failed.\n${error.stdout || error.stderr || error.message}`, { cause: error });
    }
}

export async function checkCompositeActions({ base = root, available = hasActionlint() } = {}) {
    const files = await walk("", base, (name) => metadata.has(name));
    let count = 0;
    for (const file of files) {
        const action = parse(await readFile(path.join(base, file), "utf8"));
        const steps = compositeSteps(file, action);
        if (steps) {
            assertActionPins(file, steps.flatMap((step) => typeof step.uses === "string" ? [step.uses] : []));
            assertCleanDependencyRestores(file, steps);
            if (available) { lintCompositeSteps(base, file, action, steps); }
            count += 1;
        }
    }
    return `composite actions checked ${count} (${available ? "actionlint passed" : "actionlint not installed, skipped"})`;
}
