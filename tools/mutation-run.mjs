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
    // The TAP runner spawns `node` by name. Prefer the executable that runs this gate.
    const searchPath = process.platform === "win32"
        ? Object.keys(process.env).find((name) => name.toUpperCase() === "PATH") ?? "Path" : "PATH";
    const entries = [path.dirname(process.execPath), process.env[searchPath]].filter(Boolean);
    const environment = { TMPDIR: temporary, TMP: temporary, TEMP: temporary, IFTP_TEST_TMPDIR: temporary,
        [searchPath]: entries.join(path.delimiter) };
    const previous = new Map(Object.keys(environment).map((name) => [name, process.env[name]]));
    Object.assign(process.env, environment);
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
