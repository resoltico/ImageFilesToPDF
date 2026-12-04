import { mkdirSync, readdirSync, renameSync } from "node:fs";
import path from "node:path";
import { isEntryPoint } from "./repository.mjs";

const GROUPS = new Set(["mutation-shard", "native-coverage"]);

// Keep the evidence validators independent of how Actions names its transports.
function stageAttemptArtifacts(group, downloads, destination, attempt) {
    if (!GROUPS.has(group) || !/^[1-9]\d*$/u.test(attempt ?? "")) {
        throw new Error("Specify a qualification artifact group and a GitHub run attempt.");
    }
    const suffix = `-attempt-${attempt}`;
    const entries = readdirSync(downloads, { withFileTypes: true });
    if (entries.length === 0) { throw new Error(`No ${group} artifacts for attempt ${attempt}.`); }
    if (entries.some((entry) => !entry.isDirectory() || !entry.name.startsWith(`${group}-`) ||
        !entry.name.endsWith(suffix) || entry.name.length <= group.length + suffix.length + 1)) {
        throw new Error(`Expected only ${group} directories from attempt ${attempt}.`);
    }
    mkdirSync(destination);
    for (const { name } of entries) {
        renameSync(path.join(downloads, name), path.join(destination, name.slice(0, -suffix.length)));
    }
}

if (isEntryPoint(import.meta.url)) {
    const [, , group, downloads, destination] = process.argv;
    stageAttemptArtifacts(group, downloads, destination, process.env.GITHUB_RUN_ATTEMPT);
}
