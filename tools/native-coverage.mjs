import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { validateCoverage, coverageSubject } from "./coverage-evidence.mjs";
import { nativeGaps, readV8Coverage } from "./coverage.mjs";
import { coverageProducers } from "./native-matrix.mjs";
import { nativeExcluded, nativeScope } from "./pure-modules.mjs";
import { root } from "./repository.mjs";

// A source runner lives outside dist/. The snapshot covers all source inputs
// and is taken before the suites start, independently of the reported spans.
const read = (file) => fs.readFileSync(path.join(root, file), "utf8");
const manifestInputs = [".node-version", "package.json", "package-lock.json"];
const glob = (patterns) => fs.globSync(patterns, { cwd: root }).map((file) => file.split(path.sep).join("/"));
const sourceInputs = [...glob("src/**/*.js"), ...manifestInputs];
const files = glob(nativeScope).filter((file) => !nativeExcluded.includes(file));
const scope = new Map(files.map((file) => [file, read(file)]));
const commit = execFileSync("git", ["rev-parse", "HEAD"], { cwd: root, encoding: "utf8" }).trim();
const subject = coverageSubject(commit, new Map(sourceInputs.map((file) => [file, fs.readFileSync(path.join(root, file))])));
const producers = coverageProducers();

function snapshotAt(runner) { return `${runner}.subject.json`; }

const [, , command, ...args] = process.argv;
if (command === "source") {
    const [runner] = args;
    const destination = path.resolve(runner);
    const dist = path.join(root, "dist");
    const parent = fs.realpathSync(path.dirname(destination));
    if (parent === dist || parent.startsWith(`${dist}${path.sep}`)) {
        throw new Error("Native coverage runners must be outside dist/.");
    }
    fs.writeFileSync(destination, `"use strict";\nrequire(${JSON.stringify(path.join(root, "src", "cli", "entry.js"))});\n`, { flag: "wx" });
    fs.writeFileSync(snapshotAt(destination), JSON.stringify(subject), { flag: "wx" });
} else if (command === "record") {
    const [directory, record, runner, producer] = args;
    const snapshot = JSON.parse(fs.readFileSync(snapshotAt(runner), "utf8"));
    if (snapshot.commit !== subject.commit || snapshot.digest !== subject.digest) { throw new Error("Native coverage inputs changed during the suite."); }
    const expected = producers.get(producer);
    if (!expected || expected.platform !== process.platform || expected.arch !== process.arch) {
        throw new Error(`Unexpected native coverage producer or host: ${producer}.`);
    }
    const coverage = Object.fromEntries(readV8Coverage(directory, root, (file) => scope.has(file)));
    fs.writeFileSync(record, JSON.stringify({ producer, facts: expected, subject, coverage }));
} else if (command === "gate") {
    const [directory] = args;
    const records = fs.readdirSync(directory, { recursive: true }).filter((file) => file.endsWith(".json")).map((file) => {
        const document = JSON.parse(fs.readFileSync(path.join(directory, file), "utf8"));
        if (file !== path.join(`native-coverage-${document.producer}`, "coverage.json")) {
            throw new Error(`Native coverage artifact and producer disagree: ${file}.`);
        }
        return document;
    });
    const verified = validateCoverage(records, { subject, scope, producers });
    const gaps = nativeGaps(verified, scope.keys(), (file) => scope.get(file));
    process.stdout.write(`Native coverage from ${records.length} records over ${scope.size} files.\n`);
    if (gaps.length > 0) {
        process.stderr.write(`Native coverage is not complete:\n${gaps.map((gap) => `  ${gap}`).join("\n")}\n`);
        process.exitCode = 1;
    }
} else {
    throw new Error(`Unknown native coverage command: ${command}`);
}
