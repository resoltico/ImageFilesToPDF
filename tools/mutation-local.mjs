import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { root } from "./repository.mjs";
import { mutationInputs, runMutation } from "./mutation-run.mjs";
import { assertMutationQuality, digest, strykerVersion, timeoutMetrics, verifyMutationReport } from "./mutation-report.mjs";

const FILES = ["report.json", "index.html"];

function git(args) {
    return execFileSync("git", args, { cwd: root, encoding: "utf8" });
}

function currentInputs() {
    // The local gate also checks uncommitted changes, including new test fixtures.
    const files = [...new Set(git(["ls-files", "-z", "--cached", "--others", "--exclude-standard"]).split("\0").filter(Boolean))].sort();
    const contents = files.map((file) => {
        const input = path.join(root, file);
        const stat = fs.lstatSync(input, { throwIfNoEntry: false });
        if (stat?.isSymbolicLink()) { return [file, "link", fs.readlinkSync(input)]; }
        return [file, stat?.isFile() ? digest(fs.readFileSync(input)) : null];
    });
    return { commit: git(["rev-parse", "HEAD"]).trim(), inputDigest: digest(JSON.stringify(contents)) };
}

function retainReports(directory, evidence) {
    const files = FILES.filter((file) => fs.existsSync(path.join(directory, file)));
    if (files.length === 0) { return; }
    const reports = path.join(root, "reports", "mutation");
    fs.mkdirSync(reports, { recursive: true });
    const output = fs.mkdtempSync(path.join(reports, "local-"));
    for (const file of files) { fs.copyFileSync(path.join(directory, file), path.join(output, file)); }
    const manifest = path.join(output, "evidence.json");
    fs.writeFileSync(manifest, `${JSON.stringify(evidence)}\n`, { flag: "wx" });
    console.log(`Mutation result: ${JSON.stringify({ ...evidence, directory: output, evidence: manifest })}`);
}

async function qualify(directory, concurrency) {
    const { node } = process.versions;
    const { platform, arch } = process;
    assert.equal(node, fs.readFileSync(path.join(root, ".node-version"), "utf8").trim(),
        "Mutation Node version differs from the repository pin.");
    const subject = { ...currentInputs(), toolchain: { node, platform, arch, stryker: strykerVersion } };
    const { files, testSources } = await mutationInputs();
    const jsonFile = path.join(directory, FILES[0]);
    const options = { tempDirName: path.join(directory, "sandbox"),
        htmlReporter: { fileName: path.join(directory, FILES[1]) }, jsonReporter: { fileName: jsonFile },
        ...(concurrency ? { concurrency: Number(concurrency) } : {}) };
    const evidence = { subject, outcome: "incomplete" };
    try {
        await runMutation(files, options);
        const text = fs.readFileSync(jsonFile, "utf8");
        evidence.reportDigest = digest(text);
        const report = verifyMutationReport(files, testSources, JSON.parse(text));
        assert.deepEqual(currentInputs(), { commit: subject.commit, inputDigest: subject.inputDigest },
            "Mutation inputs changed while the campaign ran.");
        evidence.outcome = "failed";
        evidence.timeouts = timeoutMetrics(report);
        evidence.metrics = assertMutationQuality(report);
        assert.equal(process.exitCode ?? 0, 0, "The mutation runner did not complete successfully.");
        evidence.outcome = "passed";
    } finally { retainReports(directory, evidence); }
}

const [, , directory, concurrency] = process.argv;
assert.ok(directory && path.isAbsolute(directory) && fs.readdirSync(directory).length === 0, "Expected an empty mutation scratch directory.");
assert.ok(concurrency === "" || (/^[1-9]\d*$/u.test(concurrency) && Number.isSafeInteger(Number(concurrency))),
    "Expected a positive mutation worker count.");
await qualify(directory, concurrency);
