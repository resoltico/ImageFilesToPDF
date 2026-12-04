import { execFileSync } from "node:child_process";
import { readFile, readdir } from "node:fs/promises";
import path from "node:path";
import { parse } from "yaml";
import { root } from "../repository.mjs";
import { assertNamedRunners } from "../runner-policy.mjs";

const WORKFLOW_ROOT = ".github/workflows";
const WORKFLOW_EXTENSION = /\.ya?ml$/u;

/*
 * An empty result means the workflows moved or the glob broke, which would
 * otherwise read as "everything passed".
 */
export function assertWorkflowsFound(files) {
    if (files.length === 0) {
        throw new Error("no workflows found; the gate expects .github/workflows");
    }
}

export function isWorkflow(name) {
    return WORKFLOW_EXTENSION.test(name);
}

/*
 * Filtered so nothing but a workflow is handed to actionlint, and sorted so
 * the gate reports the same order every run.
 */
export function selectWorkflows(entries) {
    return entries.filter(isWorkflow).sort();
}

/*
 * Every action must be pinned to a commit, not to a tag or a branch.
 *
 * A tag is a moveable label: whoever controls the action repository can point
 * v4 at different code tomorrow, and the workflow would run it with whatever
 * permissions the job holds. Dependabot rewrites these pins together with
 * their version comments, so pinning costs nothing to maintain — but nothing
 * enforced it, and a single unpinned line would have gone unnoticed.
 */
const COMMIT_PINNED = /@[\da-f]{40}$/u;

export function assertActionPins(file, actions) {
    const loose = actions.filter((action) => !action.startsWith("./") && !COMMIT_PINNED.test(action));
    if (loose.length > 0) {
        throw new Error(
            `${file}: actions must be pinned to a commit SHA, not a tag: ${
                loose.join(", ")}`
        );
    }
}

// setup-node opts npm projects into the Actions cache unless explicitly disabled.
export function assertCleanDependencyRestores(file, steps) {
    for (const { uses, with: inputs } of steps) {
        const action = typeof uses === "string" ? uses.toLowerCase() : "";
        if (action.startsWith("actions/cache@") || action.startsWith("actions/cache/") ||
            (action.startsWith("actions/setup-node@") &&
                ((inputs?.["package-manager-cache"] !== false && inputs?.["package-manager-cache"] !== "false") ||
                    Object.hasOwn(inputs, "cache")))) {
            throw new Error(`${file}: qualification jobs must disable the Actions dependency cache: ${uses}.`);
        }
    }
}

function usesIn(job) {
    // Reusable workflows use the job-level key. Ordinary actions use the step key.
    const steps = Array.isArray(job?.steps) ? job.steps : [];
    return [job?.uses, ...steps.map((step) => step?.uses)].filter((value) => typeof value === "string");
}

function runnerLabels(job) {
    const runner = job?.["runs-on"];
    const labels = runner?.labels ?? runner;
    return Array.isArray(labels) ? labels : [labels];
}

function workflowJobs(file, text) {
    try { return Object.values(parse(text)?.jobs ?? {}); }
    catch (error) { throw new Error(`${file}: invalid workflow YAML.`, { cause: error }); }
}

function checkPolicies(file, text) {
    const jobs = workflowJobs(file, text);
    assertActionPins(file, jobs.flatMap(usesIn));
    assertCleanDependencyRestores(file, jobs.flatMap((job) => Array.isArray(job?.steps) ? job.steps.filter(Boolean) : []));
    // Checks literal labels only. The native matrix producer checks its own output.
    assertNamedRunners(file, jobs.flatMap(runnerLabels));
}

async function workflowFiles() {
    return selectWorkflows(await readdir(path.join(root, WORKFLOW_ROOT)));
}

export function probeActionlint(exec = execFileSync) {
    exec("actionlint", ["--version"], { stdio: "ignore" });
}

export function hasActionlint(probe = probeActionlint) {
    try {
        probe();

        return true;
    } catch {
        return false;
    }
}

/*
 * JavaScript tests do not validate workflow definitions. actionlint checks
 * their schema, expression syntax, and the shell inside `run:` steps before
 * those mistakes reach a hosted runner.
 *
 * It is optional in the same way shellcheck is: the gate must stay runnable on
 * a machine that does not have it, and CI installs it.
 */
export function readWorkflow(file, read = readFile) {
    return read(path.join(root, WORKFLOW_ROOT, file), "utf8");
}

export function runActionlint(files, exec = execFileSync) {
    exec("actionlint", files, { stdio: "inherit" });
}

export async function checkWorkflows(options = {}) {
    // The probe is a parameter so that the decision to run actionlint can
    // be tested, not only the two answers it leads to.
    const available = options.available ?? hasActionlint(options.probe);
    const found = options.files ?? await workflowFiles();
    const run = options.run ?? runActionlint;

    assertWorkflowsFound(found);

    const read = options.read ?? readWorkflow;

    await Promise.all(found.map(async (file) => checkPolicies(file, await read(file))));

    if (!available) {
        return `${found.length} workflows (actionlint not installed, skipped)`;
    }

    // A non-zero exit throws, which fails the gate. Injected like the probe,
    // so the branch can be exercised on a machine that does not have
    // actionlint — which every Linux runner in this repository is.
    run(found.map((file) => path.join(root, WORKFLOW_ROOT, file)));

    return `${found.length} workflows, actionlint passed`;
}
