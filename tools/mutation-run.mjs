import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { Stryker } from "@stryker-mutator/core";
import { root } from "./repository.mjs";
import { unitScope, unitTestFiles } from "./pure-modules.mjs";
import { mutantKey, mutatorOptions, strykerDependencies } from "./mutation-report.mjs";

const { Instrumenter } = await import(pathToFileURL(strykerDependencies.resolve("@stryker-mutator/instrumenter")).href);

const read = (file) => fs.readFileSync(path.join(root, file), "utf8");
const scopeOf = (patterns) => fs.globSync(patterns, { cwd: root }).map((file) => file.split(path.sep).join("/")).sort();

export async function mutationInputs() {
    const testSources = new Map(scopeOf(unitTestFiles).map((file) => [file, read(file)]));
    assert.ok(testSources.size > 0, "The mutation test set is empty.");
    const specification = scopeOf(unitScope).map((name) => ({ name, mutate: true, content: read(name) }));
    const log = { debug: () => undefined, info: () => undefined, isDebugEnabled: () => false };
    const generated = await new Instrumenter(log).instrument(specification, { ignorers: [], ...mutatorOptions });
    assert.ok(generated.mutants.length > 0, "The mutation inventory is empty.");
    const files = new Map(specification.map(({ name, content }) => [name, { source: content, mutants: [] }]));
    for (const mutant of generated.mutants) {
        assert.equal(mutant.status, undefined, "The mutation inventory contains an ignored mutant.");
        files.get(mutant.fileName).mutants.push(mutantKey(mutant.fileName, mutant, 1));
    }
    return { files, testSources };
}

export async function runMutation(assignment, options) {
    assert.ok(options.tempDirName, "A mutation campaign needs an owned sandbox.");
    const sandbox = path.resolve(root, options.tempDirName);
    const temporary = fs.mkdtempSync(path.join(path.dirname(sandbox), "iftp-mutation-tests-"));
    const variables = ["TMPDIR", "TMP", "TEMP", "IFTP_TEST_TMPDIR"];
    const previous = new Map(variables.map((name) => [name, process.env[name]]));
    for (const name of variables) { process.env[name] = temporary; }
    try {
        await new Stryker({ ...options, configFile: "stryker.config.mjs", mutate: [...assignment.keys()].sort() }).runMutationTest();
    } finally {
        for (const [name, value] of previous) {
            if (value === undefined) { delete process.env[name]; }
            else { process.env[name] = value; }
        }
        fs.rmSync(temporary, { recursive: true, force: true });
    }
}
